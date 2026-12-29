/**
 * What the TypeScript readers make of answers of `acli`, for the tests of `../../src/jira_issues/answers.rs`.
 * `docs/development.md` has the commands.
 *
 * - `bun make-jira-issue-answers.js` writes `jira-issue-answers.json`.
 * - `bun make-jira-issue-answers.js <seed> <answers>` prints random ones.
 */
import path from 'node:path';
import { answersOf, BODIES, chanceOf, datesFor, linesOf, TEXTS, variantsOf } from './variants.js';

const root = path.resolve(import.meta.dir, '../../../..');
const load = (file) => import(path.join(root, file));
const [{ parseJiraAuthSite, parseJiraIssueView }, { parseJiraIssueSearch }] = await Promise.all([
  load('packages/local-collectors/src/jira-issues.ts'),
  load('packages/local-collectors/src/jira-issue-discovery.ts'),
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
const KEYS = ['KEY-1', ' key-2 ', 'KEY-0', 'KEY-007', 'K-1', 'KEY', 'KEY-1.5', 'ß-1', `${'K'.repeat(254)}-1`, '', null];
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
const ROW = { fields: { summary: 'Water the pond' }, key: 'KEY-7' };
const SEARCHES = [
  ...KEYS.map((key) => [{ key }]),
  [ROW],
  [ROW, ROW, { key: 'KEY-8' }],
  [ROW, { ...ROW, key: undefined }],
  ...COUNTS.map((total) => ({ issues: [ROW], total })),
  ...[0, -1, undefined].map((total) => ({ issues: [], total })),
  ...[{ issues: {} }, { issues: null }, { total: 1 }, { issues: [1] }, { issues: [ROW], total: 2 }],
];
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
  '',
];

const { pick, random, spoilt } = chanceOf(seed, MEMBERS);
const LINES = [
  'Site:',
  ' ',
  '\n',
  'garden',
  '.atlassian.net',
  '.',
  'x',
  '\t',
  '\r\n',
  '\u2028',
  'Site: a.atlassian.net',
];
const some = (make) => Array.from({ length: Number(amount) }, make);
const randomView = () => {
  const view = spoilt(VIEW);
  return random() < 0.2 && typeof view.fields === 'object' ? { ...view.fields, ...view } : view;
};
const [views, searches, sites] =
  seed === undefined
    ? [VIEWS, SEARCHES, SITES]
    : [
        some(randomView),
        some(() => spoilt(pick([[ROW, { key: 'KEY-8' }], { issues: [ROW, { key: 'KEY-8' }], total: 2 }]))),
        some(() => Array.from({ length: 6 }, () => pick(LINES)).join('')),
      ];

const textsOf = (bodies) => [
  ...new Set([...bodies.map((body) => JSON.stringify(body)), ...(seed === undefined ? BODIES : [])]),
];
/** The comments are compared as the store has them. */
const told = (view) => {
  const issue = parseJiraIssueView(view, 'KEY-7');
  return issue === null ? null : { ...issue, comments: JSON.stringify(issue.comments) };
};
const answers = answersOf({
  searches: await linesOf(textsOf(searches), parseJiraIssueSearch),
  sites: await linesOf([...new Set(sites)], parseJiraAuthSite),
  views: await linesOf(textsOf(views), told),
});
await (seed === undefined
  ? Bun.write(path.join(import.meta.dir, 'jira-issue-answers.json'), answers)
  : Bun.write(Bun.stdout, answers));
