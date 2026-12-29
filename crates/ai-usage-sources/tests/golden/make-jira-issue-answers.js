/**
 * What the TypeScript readers make of answers of `acli`, for the tests of `../../src/jira_issues/answers.rs`, and which
 * HTTP status they see in the body of an error, which the reader of the searches of `gh` sees in the same way.
 * `docs/development.md` has the commands.
 *
 * - `bun make-jira-issue-answers.js` writes `jira-issue-answers.json`.
 * - `bun make-jira-issue-answers.js <seed> <answers>` prints random ones.
 */
import path from 'node:path';
import { answersOf, BODIES, chanceOf, datesFor, linesOf, TEXTS, variantsOf } from './variants.js';

const root = path.resolve(import.meta.dir, '../../../..');
const load = (file) => import(path.join(root, file));
const [
  { httpStatusOf, observeJiraIssues, parseJiraAuthSite, parseJiraIssueView },
  { discoverJiraIssues },
  { parseJiraIssueObservation },
  { runPromise, succeed },
] = await Promise.all([
  load('packages/local-collectors/src/jira-issues.ts'),
  load('packages/local-collectors/src/jira-issue-discovery.ts'),
  load('packages/report-core/src/work-attention.ts'),
  load('node_modules/effect/dist/Effect.js'),
]);

const [seed, amount = '0'] = process.argv.slice(2);

const textNode = (text) => ({ text, type: 'text' });
const documentOf = (...content) => ({ content, type: 'doc', version: 1 });
const DOCUMENT = documentOf(
  {
    content: [textNode('Looks '), textNode('good'), { attrs: { id: '1', text: '@Ann' }, type: 'mention' }],
    type: 'paragraph',
  },
  { content: [{ content: [textNode('done\nnow')], type: 'listItem' }], type: 'bulletList' },
);
const comment = (id, day, body) => ({
  author: { displayName: 'Ann Field', emailAddress: 'ann@example.com' },
  body,
  created: `2026-07-${day}T10:00:00.000+0200`,
  id,
});
const FIELDS = {
  assignee: { displayName: 'Bo Plant', emailAddress: 'bo@example.com', name: 'bo' },
  comment: { comments: [comment('10', '10', 'First'), comment('11', '12', DOCUMENT)], total: 2 },
  parent: { key: 'KEY-1' },
  sprint: [{ name: 'One' }, { name: 'Two' }],
  status: { name: 'In Progress', statusCategory: { key: 'indeterminate', name: 'In Progress' } },
  summary: 'Water the pond',
  updated: '2026-07-14T10:30:00.123+0200',
};
const VIEW = { fields: FIELDS, key: 'KEY-7', self: 'https://jira.example.com/rest/api/2/issue/10007' };

/** Boxes in boxes, with a text in the innermost one. */
const nested = (depth) =>
  Array.from({ length: depth }).reduce((inner) => ({ content: [inner], type: 'box' }), textNode('deep'));
const PEOPLE = [
  ...['ann@example.com', ' Ann @ Field', '@ann', ' ', 'someone', '\u00a0Ann\ufeff'],
  ...['x'.repeat(64), 'x'.repeat(65), `${'x'.repeat(63)}🌱`, `${'x'.repeat(63)} y`],
];
const DATES = [
  ...datesFor(seed === undefined),
  ...['2026-07-14T10:00:00+0200', '2026-07-14T10:00:00.000-0930', '2026-07-14T10:00:00+020', '2026-07-14T10:00+0000'],
  ...['2026-07-14T10:00:00.000+2500', '-0100', false],
];
const KEYS = [
  ...['KEY-1', ' key-2 ', 'KEY-0', 'KEY-007', 'K-1', 'KEY', 'KEY-1.5', 'ß-1', '', null],
  // As long as the store takes one, and longer. A letter may become two in capitals.
  ...[254, 255].map((length) => `${'K'.repeat(length)}-1`),
  ...[127, 128].map((length) => `${'ß'.repeat(length)}-1`),
  ` ${'k'.repeat(254)}-1 `,
];
const NAMES = ['done', 'DONE', 'new', 'In Progress', 'to do', 'No Category', 'undefined', 'constructor', '__proto__'];
const ADDRESSES = [
  'https://garden.atl-paas.net/rest/api/3/issue/1',
  'https://garden.atl-paas.net',
  'https://jira.example.com/browse/KEY-7',
  'https://jira.example.com/browse/KEY-8?a=b#c',
  'https://jira.example.com/a/b/rest/api/latest/issue/KEY-7',
  'https://jira.example.com/rest/api/2/issue/',
  'https://jira.example.com/rest/api/2/issue/1/comment',
  'https://jira.example.com/browse/KEY-7/',
  'https://jira.example.com/browse/caf\u00e9',
  'https://jira.example.com//browse/KEY-7',
  'https://jira.example.com/a b/browse/KEY-7',
  'https://jira.example.com/a%20b/../c/browse/KEY-7',
  'https://jira.example.com\\browse\\KEY-7',
  'HTTPS://JIRA.example.com:443/browse/KEY-7',
  'http://jira.example.com:8080/browse/KEY-7',
  'https://jira.\u00e9xample.com/browse/KEY-7',
  'https://user@jira.example.com/browse/KEY-7',
  'https://:word@jira.example.com/browse/KEY-7',
  'https://@jira.example.com/browse/KEY-7',
  'https://api.atlassian.com/ex/jira/1/rest/api/3/issue/1',
  'https://127.1/browse/KEY-7',
  'https://[::1]/browse/KEY-7',
  'ftp://jira.example.com/browse/KEY-7',
  'jira.example.com/browse/KEY-7',
  'https:jira.example.com/browse/KEY-7',
  ' https://jira.example.com/browse/KEY-7',
  'https://',
];
const PEOPLES = PEOPLE.flatMap((name) => [
  name,
  { displayName: name },
  { name },
  { emailAddress: name },
  { displayName: 1, name },
]);
const BODY = [
  ...['', ' a \n\t b\u00a0\ufeff ', 'x'.repeat(280), 'x'.repeat(281), `${'x'.repeat(279)}🌱`, '\u2028a\u0085'],
  ...[null, 1, [], [textNode('a'), [textNode('b')]], textNode('alone'), { text: 1 }, { attrs: { text: 1 } }],
  { attrs: { text: 'told' }, content: textNode('inside'), text: 'said' },
  { attrs: [], content: { content: textNode('inside') } },
  ...[9, 10, 11].map(nested),
  // As deep as it is read, and one more.
  ...[20, 21].map((depth) => Array.from({ length: depth }).reduce((inner) => [inner], textNode('in lists'))),
  documentOf(textNode('x'.repeat(278)), textNode('y')),
  documentOf(textNode('x'.repeat(279)), textNode('y')),
  documentOf(textNode(' '.repeat(279)), textNode('y')),
  // As many parts as are read, and one more. A text counts with what it does not contain.
  ...[1997, 1998].map((count) => [...Array.from({ length: count }, () => 0), textNode('last')]),
  ...[998, 999].map((count) => [...Array.from({ length: count }, () => ({ type: 'rule' })), textNode('last')]),
];
const COUNTS = [0, 1, 3, -1, 1.5, 9_007_199_254_740_991, 9_007_199_254_740_992, null, '3'];
const MEMBERS = {
  assignee: [...PEOPLES, []],
  author: [...PEOPLES, 1, []],
  body: BODY,
  comment: [
    [],
    [comment('1', '14', 'One')],
    { comments: [] },
    { total: 3 },
    { comments: {}, total: 1 },
    { comments: [comment('1', '14', 'One')] },
    ...[10, 11].map((count) => ({
      comments: Array.from({ length: count }, (_, index) => comment(index, String(10 + (index % 7)), `No. ${index}`)),
      total: 40,
    })),
    [comment('1', '14', 'One'), null],
  ],
  created: DATES,
  displayName: PEOPLE,
  emailAddress: PEOPLE,
  id: ['', ' ', 7, 1.5, 1e21, -0, 'x'.repeat(513), null, {}],
  key: KEYS,
  name: [...TEXTS, ...NAMES],
  parent: [...KEYS, {}, { key: null }, { key: 1 }, []],
  self: ADDRESSES,
  sprint: [...TEXTS, {}, [], { name: 'Now' }, { name: 1 }, [{ name: 'One' }, null], [[]]],
  status: [...TEXTS, ...NAMES, {}, [], { name: 'Now' }, { name: 'Now', statusCategory: 'done' }],
  statusCategory: [null, 'done', {}, [], ...NAMES.flatMap((name) => [{ key: name }, { name }, { key: 'x', name }])],
  summary: TEXTS,
  total: COUNTS,
  updated: DATES,
};
const without = (value, name) => Object.fromEntries(Object.entries(value).filter(([key]) => key !== name));
const flat = { ...FIELDS, key: 'KEY-7', url: VIEW.self };
const VIEWS = [
  VIEW,
  // Each member alone, so that what is recorded stays small.
  ...Object.entries(FIELDS).flatMap(([name, value]) =>
    variantsOf({ [name]: value }, MEMBERS).map((fields) => ({ fields })),
  ),
  ...variantsOf(without(VIEW, 'fields'), MEMBERS),
  ...Object.keys(VIEW).map((name) => without(VIEW, name)),
  ...Object.keys(FIELDS).map((name) => ({ ...VIEW, fields: without(FIELDS, name) })),
  flat,
  { ...flat, self: 1 },
  { ...flat, self: null, url: 1 },
  { ...flat, url: ADDRESSES[0] },
  { ...VIEW, self: ADDRESSES[0], url: 'https://jira.example.com/browse/KEY-7' },
  { ...without(flat, 'comment'), comments: [comment('1', '14', 'One')], updatedAt: '2026-07-14T10:00:00Z' },
  { ...without(flat, 'updated'), createdAt: 'x', updatedAt: '2026-07-14T10:00:00Z' },
  { ...VIEW, fields: { ...FIELDS, comment: null, comments: [{ createdAt: '2026-07-14T10:00:00Z' }] } },
  ...[null, [], 'x', 1].map((fields) => ({ ...flat, fields })),
];
/** What no JavaScript program writes: lists in lists, deeper than a reader may go, and a number that no double holds. */
const deep = (depth) => `${'['.repeat(depth)}${']'.repeat(depth)}`;
const VIEW_TEXTS = [
  ...[127, 128, 5000].flatMap((depth) => [
    `{"key":"KEY-7","fields":{"status":"Done","description":${deep(depth)}}}`,
    `{"key":"KEY-7","fields":{"status":"Done"},"names":${deep(depth)}}`,
    `{"key":"KEY-7","fields":{"status":"Done","sprint":${deep(depth)}}}`,
    `{"key":"KEY-7","fields":{"comment":[{"created":"2026-07-14T10:00:00Z","body":[{"text":"a"},${deep(depth)}]}]}}`,
  ]),
  ...['assignee', 'comment', 'parent', 'sprint', 'status', 'summary', 'updated'].flatMap((name) => [
    `{"key":"KEY-7","fields":{"summary":"Water","${name}":1e400}}`,
    `{"key":"KEY-7","summary":"Water","${name}":1e400}`,
  ]),
  '{"key":"KEY-7","status":"Done","fields":1e400}',
  '{"key":1e400,"status":"Done"}',
  '{"key":"KEY-7","fields":{"status":{"name":"Done","statusCategory":1e400}}}',
  '{"key":"KEY-7","fields":{"parent":{"key":1e400}}}',
  '{"key":"KEY-7","fields":{"assignee":{"name":1e400}}}',
  '{"key":"KEY-7","fields":{"comment":{"comments":[],"total":1e400}}}',
  '{"key":"KEY-7","fields":{"comment":[{"created":"2026-07-14T10:00:00Z","author":1e400,"body":1e400}]}}',
  '{"key":"KEY-7","self":1e400,"fields":{"status":"Done"}}',
];
const SEARCH_TEXTS = [
  ...[127, 128, 5000].flatMap((depth) => [
    `[{"key":"KEY-7","fields":{"description":${deep(depth)}}}]`,
    `{"issues":[{"key":"KEY-7","fields":{"description":${deep(depth)}}}],"total":1,"names":${deep(depth)}}`,
  ]),
  ...['[{"key":1e400}]', '{"issues":1e400}', '{"issues":[{"key":"KEY-7"}],"total":1e400}', '1e400'],
];
const ROW = { fields: { summary: 'Water the pond' }, key: 'KEY-7' };
const rows = (count) => Array.from({ length: count }, (_, index) => ({ key: `KEY-${index + 1}` }));
const SEARCHES = [
  ...KEYS.map((key) => [{ key }]),
  // As many as one search gives, and more. One that is given twice counts for two.
  ...[49, 50, 51].flatMap((count) => [rows(count), { issues: rows(count), total: count }]),
  [...rows(49), ROW],
  [ROW],
  [ROW, ROW, { key: 'KEY-8' }],
  [ROW, { ...ROW, key: undefined }],
  ...COUNTS.map((total) => ({ issues: [ROW], total })),
  ...[0, -1, undefined].map((total) => ({ issues: [], total })),
  ...[{ issues: {} }, { issues: null }, { total: 1 }, { issues: [1] }, { issues: [ROW], total: 2 }],
];
const NAMES_OF_STATUS = ['status', 'statusCode', 'httpStatus', 'code'];
const STATUSES = [404, '404', 401, 403, 500, 500.5, 404.5, 599.5, ' 404', null];
const REFUSED = Object.fromEntries(NAMES_OF_STATUS.map((name) => [name, 'refused']));
const NO_CARRIER = [null, 'x', [], {}, 404];
const REFUSALS = [
  { ...REFUSED, error: { ...REFUSED, code: 403 }, response: { code: 404, httpStatus: 401 } },
  { error: 'x', response: { ...REFUSED, code: 404 } },
]
  .flatMap((body) =>
    variantsOf(body, {
      ...Object.fromEntries(NAMES_OF_STATUS.map((name) => [name, STATUSES])),
      error: NO_CARRIER,
      response: NO_CARRIER,
    }),
  )
  .concat([[{ status: 404 }]]);
/** Whatever may stand for a status, and numbers as no JavaScript program writes them. */
const REFUSED_TEXTS = [
  ...['99', '99.9', '100', '100.5', '401.25', '599', '599.0000000000001', '600', '-404', '-0', '1e21', '1e400'],
  ...['404.0', '4.04e2', '40400e-2', '500.50', '404.000000000000001', '"0404"', '"+40"', '"404 "', '"40"', '"4e2"'],
  ...['"\u0664\u0660\u0664"', '""', 'true', '[404]', '{"status":404}'],
]
  .flatMap((status) => [`{"status":${status}}`, `{"status":${status},"code":401}`])
  .concat(
    [127, 128, 5000].flatMap((depth) => [
      `{"status":404,"details":${deep(depth)}}`,
      `{"error":{"code":"401","details":${deep(depth)}}}`,
    ]),
  );
const SITES = [
  'Site: garden.atlassian.net',
  '✓ Authenticated\n  Site: Garden-1.Atlassian.net\n  Site:\tgarden-1.x.atlassian.net \r\n  Email: ann@example.com\n',
  'Site:\n\n  garden.atlassian.net\n\nMore',
  '\n \u00a0Site:garden.atlassian.net\ufeff',
  'The Site: garden.atlassian.net',
  'Site: garden.atlassian.net.example.com',
  'Site: https://garden.atlassian.net',
  'Site: garden.atlassian.net (default)',
  'Site: .atlassian.net',
  'Site: -.atlassian.net',
  'Site: garden.atlassian.net\u2028x',
  'Site: garden.atlassian.net\u0085',
  'Site: g\u00e4rden.atlassian.net',
  'Site: one.example.com\nSite: two.atlassian.net\nSite: three.atlassian.net',
  'site: garden.atlassian.net',
  'Site: garden.atlassian.net.atlassian.net',
  // What follows the label may be on a later line, and another label is no site.
  'Site:\r\n\u2029\u00a0\ngarden.atlassian.net x\n Site:\n\u2028two.atlassian.net\v\f\ufeff\u2029x',
  'Site:\nSite:\nSite: garden.atlassian.net',
  'Site:Site: garden.atlassian.net',
  'Site: Site: garden.atlassian.net\nSite: two.atlassian.net',
  'Site: garden.atlassian.net Site: garden.atlassian.net',
  'Site : garden.atlassian.net',
  'Site:',
  'Site:\n',
  '',
];

const { pick, random, spoilt } = chanceOf(seed, MEMBERS);
/** What may be in the answer about the login, with more blanks and ends of lines, so that some sites stand alone. */
const PARTS = [
  ...['Site:', 'Site:', 'Site', ':', 'site:', 'Site: a.atlassian.net', 'a.atlassian.net', 'garden', '.atlassian.net'],
  ...['.', '-', 'x', '\u00e9', '(default)', ' ', ' ', '\t', '\u00a0', '\ufeff', '\u0085', '\v'],
  ...['\n', '\n', '\n', '\r', '\r\n', '\u2028', '\u2029', '\n  '],
];
const some = (make) => Array.from({ length: Number(amount) }, make);
const randomLogin = () => Array.from({ length: Math.floor(random() * 24) }, () => pick(PARTS)).join('');
const randomCarrier = () =>
  Object.fromEntries(NAMES_OF_STATUS.filter(() => random() < 0.4).map((name) => [name, pick(STATUSES)]));
const randomRefusal = () => ({
  ...randomCarrier(),
  ...(random() < 0.5 ? { error: pick([randomCarrier(), randomCarrier(), null, 'x', []]) } : {}),
  ...(random() < 0.5 ? { response: pick([randomCarrier(), randomCarrier(), null, 404]) } : {}),
});
const randomView = () => {
  const view = spoilt(VIEW);
  return random() < 0.2 && typeof view.fields === 'object' ? { ...view.fields, ...view } : view;
};
const [views, searches, sites, refusals] =
  seed === undefined
    ? [VIEWS, SEARCHES, SITES, REFUSALS]
    : [
        some(randomView),
        some(() => spoilt(pick([[ROW, { key: 'KEY-8' }], { issues: [ROW, { key: 'KEY-8' }], total: 2 }]))),
        some(randomLogin),
        some(randomRefusal),
      ];

const textsOf = (bodies) => [
  ...new Set([...bodies.map((body) => JSON.stringify(body)), ...(seed === undefined ? BODIES : [])]),
];
/** Whoever reads a look in the store, or stores one, asks this first. */
const isTaken = (issue) =>
  parseJiraIssueObservation({
    ...issue,
    key: 'KEY-7',
    machineId: 'desk',
    observedAt: '2026-07-15T10:00:00.000Z',
    outcome: 'observed',
    outcomeMessage: null,
  }) !== null;
/** The comments are compared as the store has them. */
const told = (view) => {
  const issue = parseJiraIssueView(view, 'KEY-7');
  return issue === null
    ? null
    : { ...issue, comments: JSON.stringify(issue.comments), ...(isTaken(issue) ? {} : { isTaken: false }) };
};
const ending = (exitCode, stdout) => () => succeed({ durationMs: 1, exitCode, stdout });
/** What a search finds, and whether there may be more. */
const found = async (stdout) => {
  const { keys, outcome, truncated } = await runPromise(discoverJiraIssues({ run: ending(0, stdout) }));
  return outcome === 'observed' ? [keys, truncated] : null;
};
const said = ({ outcome, outcomeMessage }) => [outcome, outcomeMessage];
/** The status in an answer, how a look and a search end with it, and whether the next issue is looked at all the same. */
const refused = async (stdout) => {
  const run = ending(1, stdout);
  const context = { concurrency: 1, machineId: 'desk', now: () => new Date(0), run };
  const { observations } = await runPromise(observeJiraIssues({ ...context, keys: ['KEY-7', 'KEY-8'] }));
  const [look, next] = observations.map(said);
  const status = look[0] === 'invalid' || stdout.trim() === '' ? null : httpStatusOf(JSON.parse(stdout));
  return {
    isForAll: look[1] !== next[1],
    look,
    search: said(await runPromise(discoverJiraIssues({ run }))),
    status: status === null ? null : String(status),
  };
};
const answers = answersOf({
  refusals: await linesOf([...textsOf(refusals), ...(seed === undefined ? REFUSED_TEXTS : [])], refused),
  searches: await linesOf([...textsOf(searches), ...(seed === undefined ? SEARCH_TEXTS : [])], found),
  sites: await linesOf([...new Set(sites)], parseJiraAuthSite),
  views: await linesOf([...textsOf(views), ...(seed === undefined ? VIEW_TEXTS : [])], told),
});
await (seed === undefined
  ? Bun.write(path.join(import.meta.dir, 'jira-issue-answers.json'), answers)
  : Bun.write(Bun.stdout, answers));
