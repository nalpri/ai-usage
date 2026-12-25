/**
 * What the TypeScript readers make of answers of `gh`, for the tests of `../../src/pull_requests/answers.rs`.
 * `docs/development.md` has the commands.
 *
 * - `bun make-pull-request-answers.js` writes `pull-request-answers.json`.
 * - `bun make-pull-request-answers.js <seed> <answers>` prints random ones.
 *
 * A date in them is a text, or nothing: what else the TypeScript readers take for one is not taken by the others.
 */
import { createHash } from 'node:crypto';
import path from 'node:path';

const root = path.resolve(import.meta.dir, '../../../..');
const load = (file) => import(path.join(root, file));
const [{ observePullRequests }, { parsePullRequestSearch }, { answeringRunner, singleMutations }, { runPromise }] =
  await Promise.all([
    load('packages/local-collectors/src/github-pull-requests.ts'),
    load('packages/local-collectors/src/github-pull-request-discovery.ts'),
    load('packages/local-collectors/src/test-fixtures/foreign-output-corpus.ts'),
    load('node_modules/effect/dist/Effect.js'),
  ]);

const [seed, amount = '0'] = process.argv.slice(2);

const VIEW = {
  baseRefName: 'main',
  closedAt: null,
  createdAt: '2026-07-14T08:00:00Z',
  headRefName: 'feat/plot',
  isCrossRepository: false,
  isDraft: false,
  mergeable: 'MERGEABLE',
  mergedAt: null,
  mergeStateStatus: 'CLEAN',
  reviewDecision: 'APPROVED',
  state: 'OPEN',
  statusCheckRollup: [{ conclusion: 'SUCCESS', status: 'COMPLETED' }, { state: 'SUCCESS' }],
  title: 'Add a plot',
  updatedAt: '2026-07-15T08:30:00Z',
  url: 'https://github.com/example/garden/pull/7',
};
const PULL_REQUEST = {
  reviews: {
    nodes: [{ author: { login: 'gardener' }, state: 'APPROVED', submittedAt: '2026-07-14T10:00:00Z' }],
    totalCount: 1,
  },
  reviewThreads: { nodes: [{ isResolved: false }, { isResolved: true }], totalCount: 2 },
  timelineItems: {
    nodes: [{ __typename: 'ReadyForReviewEvent', actor: { login: 'planter' }, createdAt: '2026-07-14T09:00:00Z' }],
    totalCount: 1,
  },
};
const answerOf = (pullRequest) => ({ data: { repository: { pullRequest } } });
const ROW = {
  isDraft: false,
  number: 7,
  repository: { name: 'garden', nameWithOwner: 'example/garden' },
  title: 'Add a plot',
  updatedAt: '2026-07-15T08:30:00Z',
  url: 'https://github.com/example/garden/pull/7',
};

/** What each member can be besides, by its name. */
const DATES = [
  '2026-07-14T10:00:00+02:00',
  '2026-07-14T10:00:00.123456Z',
  // The zone of the machine says which instant this is, so it is in no recorded answer.
  ...(seed === undefined ? [] : ['2026-07-14T10:00:00']),
  '2026-07-14T10:00Z',
  '2026-07-14',
  '2026-02-30T10:00:00Z',
  '2026-07-14T24:00:00Z',
  '2026-07-14T10:61:00Z',
  ' 2026-07-14T10:00:00Z',
  '2026-07-14 10:00:00Z',
  '',
  'x',
  null,
];
const LONG = ['x'.repeat(256), 'x'.repeat(257), `${'x'.repeat(255)}🌱`, `${'é'.repeat(254)}🌱x`, '\ud83c'];
const TEXTS = ['', ' ', 'été 🌱', ...LONG];
const COUNTS = [0, 1, 2, 3, -1, 1.5, 100, 101, 9_007_199_254_740_991, 9_007_199_254_740_992, null, '1'];
const check = (status) => [{ state: status }];
const run = (status, conclusion) => [{ conclusion, status }];
const milestones = (name, kinds) => kinds.map((kind) => ({ [name]: kind }));
const address = (rest) => `https://github.com/${rest}`;
const MEMBERS = {
  __typename: ['ReadyForReviewEvent', 'ConvertToDraftEvent', 'ClosedEvent', 'ReopenedEvent', 'MergedEvent'],
  baseRefName: TEXTS,
  closedAt: DATES,
  createdAt: DATES,
  headRefName: TEXTS,
  isCrossRepository: [true, null, 'true', 1],
  isDraft: [true, null, 'false', 0],
  isResolved: [true, false, null, 1],
  login: ['', ...LONG],
  mergeable: ['CONFLICTING', 'UNKNOWN', 'mergeable', ''],
  mergedAt: DATES,
  mergeStateStatus: ['BEHIND', 'BLOCKED', ...TEXTS],
  nameWithOwner: ['Example/Garden', 'example/gar_den.x', 'example', 'example/', '/garden', 'a/b/c', 'ex.ample/garden'],
  number: [0, -7, 7.5, 7, 1e21, '7'],
  reviewDecision: ['CHANGES_REQUESTED', ...TEXTS],
  state: ['OPEN', 'MERGED', 'CLOSED', 'open', 'APPROVED', 'CHANGES_REQUESTED', 'COMMENTED', 'SUCCESS', 'FAILURE'],
  statusCheckRollup: [
    ...['SUCCESS', 'SKIPPED', 'NEUTRAL', 'FAILURE', 'ERROR', 'CANCELLED', 'TIMED_OUT'].map(check),
    ...['PENDING', 'IN_PROGRESS', 'QUEUED', 'EXPECTED', 'WAITING', 'STALE', 'success', '', null, 1].map(check),
    ...['FAILURE', 'SKIPPED', 'ACTION_REQUIRED', '', null].map((conclusion) => run('COMPLETED', conclusion)),
    ...['QUEUED', 'IN_PROGRESS', 'WAITING', 'completed', null].map((status) => run(status, 'FAILURE')),
    [...check('SUCCESS'), ...check('PENDING'), ...check('STALE')],
    [...check('SUCCESS'), ...check('STALE')],
    [...check('PENDING'), ...run('COMPLETED', 'FAILURE')],
    [{ conclusion: 'SUCCESS', state: 'FAILURE', status: 'COMPLETED' }],
    [null, 1, 'SUCCESS', []],
    // More than the last fifty, or the first ones.
    [...Array.from({ length: 50 }, () => check('SUCCESS')[0]), ...run('COMPLETED', 'FAILURE')],
    [...run('COMPLETED', 'FAILURE'), ...Array.from({ length: 50 }, () => check('SUCCESS')[0])],
  ],
  submittedAt: DATES,
  title: TEXTS,
  totalCount: COUNTS,
  updatedAt: DATES,
  url: [
    ...['Example/GARDEN/pull/7', 'example/garden/pull/7/', 'example/garden/pull/07', 'example/garden/pull/8'].map(
      address,
    ),
    ...['example/garden/pull/7?a=1#b', 'example/garden/issues/7', 'example/garden/pull/7/files'].map(address),
    'http://github.com/example/garden/pull/7',
    'https://GitHub.com:8443/example/garden/pull/7',
    'https://user:word@github.com/example/garden/pull/7',
    'https://example.com/example/garden/pull/7',
    'github.com/example/garden/pull/7',
    address(`example/garden/pull/7?${'x'.repeat(4055)}`),
    address(`example/garden/pull/7?${'x'.repeat(4056)}`),
  ],
};
const OTHERS = [null, '', 'x', 7, true, {}, []];
const DATE_NAMES = new Set(['closedAt', 'createdAt', 'mergedAt', 'submittedAt', 'updatedAt']);
const isDated = (value) =>
  typeof value !== 'object' ||
  value === null ||
  Object.entries(value).every(([name, member]) =>
    DATE_NAMES.has(name) ? member === null || typeof member === 'string' : isDated(member),
  );
/** Each member of it replaced by each of its values. */
const variantsOf = (base) => {
  const variants = [];
  const walk = (value, put) => {
    for (const [name, member] of Object.entries(value)) {
      const replace = (other) =>
        put(Array.isArray(value) ? value.with(Number(name), other) : { ...value, [name]: other });
      variants.push(...(MEMBERS[name] ?? []).map(replace));
      if (typeof member === 'object' && member !== null) {
        walk(member, replace);
      }
    }
  };
  walk(base, (whole) => whole);
  return variants;
};
const events = [
  ['ReopenedEvent', '2026-07-14T10:00:00Z'],
  ['ClosedEvent', '2026-07-14T10:00:00Z'],
  ['ConvertToDraftEvent', '2026-07-14T10:00:00+00:00'],
  ['ReadyForReviewEvent', '2026-07-14T09:59:59.999Z'],
].map(([__typename, createdAt], index) => ({
  __typename,
  actor: index === 0 ? null : { login: 'planter' },
  createdAt,
}));
const threads = (count) => Array.from({ length: count }, (_, index) => ({ isResolved: index % 2 === 0 }));
/** As many of each as are asked for, one a second. */
const secondOf = (index) => `2026-07-14T10:00:${String(index).padStart(2, '0')}Z`;
const many = {
  reviews: Array.from({ length: 50 }, (_, index) => ({
    ...PULL_REQUEST.reviews.nodes[0],
    submittedAt: secondOf(index),
  })),
  timelineItems: Array.from({ length: 30 }, (_, index) => ({ ...events[1], createdAt: secondOf(index) })),
};
const manyOf = (reviews, timelineItems) =>
  answerOf({
    ...PULL_REQUEST,
    reviews: { nodes: many.reviews, totalCount: reviews },
    timelineItems: { nodes: many.timelineItems, totalCount: timelineItems },
  });
const VIEWS = [VIEW, ...singleMutations(VIEW).map(([, body]) => body), ...variantsOf(VIEW)];
const DETAILS = [
  ...[PULL_REQUEST, ...singleMutations(PULL_REQUEST).map(([, body]) => body), ...variantsOf(PULL_REQUEST)].map(
    answerOf,
  ),
  ...[null, [], [1], {}, 0, '', false].map((errors) => ({ ...answerOf(PULL_REQUEST), errors })),
  ...[null, [], {}, 'x'].flatMap((other) => [other, { data: other }, { data: { repository: other } }, answerOf(other)]),
  answerOf({ ...PULL_REQUEST, timelineItems: { nodes: events, totalCount: 4 } }),
  answerOf({ ...PULL_REQUEST, timelineItems: { nodes: events, totalCount: 40 } }),
  ...[
    [50, 30],
    [51, 30],
    [50, 31],
  ].map(([reviews, timelineItems]) => manyOf(reviews, timelineItems)),
  answerOf({ ...PULL_REQUEST, reviewThreads: { nodes: threads(100), totalCount: 100 } }),
  answerOf({ ...PULL_REQUEST, reviewThreads: { nodes: threads(100), totalCount: 101 } }),
];
const SEARCHES = [
  [],
  [ROW],
  [ROW, { ...ROW, number: 8, url: address('example/garden/pull/8') }],
  [ROW, { ...ROW, title: null }],
  ...[...singleMutations(ROW).map(([, body]) => body), ...variantsOf(ROW)].map((row) => [row]),
  ...MEMBERS.nameWithOwner.map((name) => [
    { ...ROW, repository: { nameWithOwner: name }, url: address(`${name}/pull/7`) },
  ]),
  ...[1, 9_007_199_254_740_991, 9_007_199_254_740_992].map((number) => [
    { ...ROW, number, url: address(`example/garden/pull/${String(number)}`) },
  ]),
];
const BODIES = ['', ' \n', 'not json', '{"a":', 'null', '"x"', '7', '[]', '{}', '[7]', '[null]'];

let state = seed ?? '';
const random = () => {
  state = createHash('sha256').update(state).digest('hex');
  return Number.parseInt(state.slice(0, 12), 16) / 2 ** 48;
};
const pick = (values) => values[Math.floor(random() * values.length)];
/** Some members replaced, one out of eight, and most of them by what they can be. */
const spoilt = (value, name) => {
  if (name !== undefined && random() < 0.06) {
    return pick(random() < 0.85 ? (MEMBERS[name] ?? OTHERS) : OTHERS);
  }
  if (Array.isArray(value)) {
    return value.map((member) => spoilt(member));
  }
  return typeof value === 'object' && value !== null
    ? Object.fromEntries(Object.entries(value).map(([key, member]) => [key, spoilt(member, key)]))
    : value;
};
const randomDetail = () => {
  const some = (values) => values.filter(() => random() < 0.7);
  const listed = (nodes) => ({ nodes, totalCount: nodes.length + (random() < 0.2 ? 1 : 0) });
  const reviews = milestones('state', ['APPROVED', 'CHANGES_REQUESTED', 'APPROVED']).map((review) => ({
    ...review,
    author: pick([{ login: 'gardener' }, null]),
    submittedAt: pick(['2026-07-14T10:00:00Z', '2026-07-14T09:00:00Z', '2026-07-14T12:00:00+02:00']),
  }));
  return answerOf({
    reviews: listed(some(reviews)),
    reviewThreads: listed(threads(Math.floor(random() * 4))),
    timelineItems: listed(some(events)),
  });
};
const some = (make) => Array.from({ length: Number(amount) }, make);
const [views, details, searches] =
  seed === undefined
    ? [VIEWS, DETAILS, SEARCHES]
    : [
        some(() => spoilt({ ...VIEW, state: pick(['OPEN', 'MERGED', 'CLOSED']) })),
        some(() => spoilt(randomDetail())),
        some(() => spoilt([ROW, { ...ROW, number: 8, url: address('example/garden/pull/8') }])),
      ];

const textsOf = (bodies) => [
  ...new Set([...bodies.filter(isDated).map((body) => JSON.stringify(body)), ...(seed === undefined ? BODIES : [])]),
];
const LINK = { host: 'github.com', number: 7, repository: 'example/garden' };
const observe = async (view, detail) => {
  const outputs = { 'api graphql': detail, 'auth token': 'word', 'pr view': view };
  const { observations } = await runPromise(
    observePullRequests({
      links: [LINK],
      machineId: 'desk',
      now: () => new Date('2026-07-15T10:00:00Z'),
      run: answeringRunner((asked) => ({ stdout: outputs[asked.slice(0, 2).join(' ')] })),
    }),
  );
  return observations[0];
};
const ASKED = new Set(['accountLabel', 'discoveryRole', 'host', 'machineId', 'number', 'observedAt', 'repository']);
const shown = (observation, names) =>
  Object.fromEntries(
    Object.entries(observation).filter(([name]) => (names === undefined ? !ASKED.has(name) : names.has(name))),
  );
const DETAIL_NAMES = new Set(['history', 'outcomeMessage', 'unresolvedReviewThreads']);
const lines = async (texts, read) =>
  (await Promise.all(texts.map(async (text) => JSON.stringify([text, await read(text)])))).join(',\n');
const DETAIL = JSON.stringify(answerOf(PULL_REQUEST));
const parts = {
  details: await lines(textsOf(details), async (told) =>
    shown(await observe(JSON.stringify(VIEW), told), DETAIL_NAMES),
  ),
  searches: await lines(textsOf(searches), parsePullRequestSearch),
  views: await lines(textsOf(views), async (view) => {
    const observation = await observe(view, DETAIL);
    return observation.outcome === 'observed' ? shown(observation) : null;
  }),
};
const answers = `{\n${Object.entries(parts)
  .map(([name, listed]) => `${JSON.stringify(name)}: [\n${listed}\n]`)
  .join(',\n')}\n}\n`;
await (seed === undefined
  ? Bun.write(path.join(import.meta.dir, 'pull-request-answers.json'), answers)
  : Bun.write(Bun.stdout, answers));
