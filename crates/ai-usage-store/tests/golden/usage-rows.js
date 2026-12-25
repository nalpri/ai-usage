/**
 * Writes `usage-rows.json`, what the TypeScript code says of stored usage rows:
 * `bun crates/ai-usage-store/tests/golden/usage-rows.js`. Synthetic data only. It opens no store.
 *
 * Each row is a change of one row that keeps every rule. Its digests are made again after the change, so what is judged
 * is the rule and not the digest.
 */
import path from 'node:path';

const root = path.resolve(import.meta.dir, '../../../..');
const core = (file) => import(path.join(root, 'packages/report-core/src', file));
const [
  { isSerializedMergeRow, mergeRowIdentity, migrateLegacySerializedMergeRow, usageContentHash },
  { enrichmentContentHash, rtkSavingsFromRow },
] = await Promise.all([core('merge-bundle.ts'), import(path.join(root, 'packages/usage-store/src/rtk-savings.ts'))]);

const AT = '2026-06-01T10:00:00.000Z';
const LATER = '2026-06-01T10:01:00.000Z';
const branch = (name, change) => ({
  firstObservedAt: AT,
  lastObservedAt: LATER,
  name,
  provenance: 'harness-recorded',
  webUrl: `https://github.com/fixture/project/tree/${name}`,
  ...change,
});
const request = (number, change) => ({
  number,
  observedAt: AT,
  provenance: 'session-pr-link',
  repository: 'fixture/project',
  url: `https://github.com/fixture/project/pull/${number}`,
  ...change,
});
const segment = (model, change) => ({
  costApprox: 0.1,
  costKnown: true,
  model,
  tokCr: 1,
  tokCw: 2,
  tokIn: 3,
  tokOut: 4,
  ...change,
});

const VCS = {
  branches: [branch('main'), branch('feature/a')],
  headCommit: {
    hash: 'ABCDEF0123',
    observedAt: AT,
    provenance: 'local-derived',
    webUrl: 'https://github.com/fixture/project/commit/abcdef0123',
  },
  partial: false,
  pullRequests: [request(1), request(2)],
  repository: {
    host: 'github.com',
    ownerPath: 'fixture/project',
    provenance: 'harness-recorded',
    webUrl: 'https://github.com/fixture/project',
  },
};

const ROW = {
  activeDate: LATER,
  ambiguous: true,
  calls: 3,
  costActual: 0.5,
  costApprox: 0.2,
  costKnown: true,
  costQuota: 0.1,
  date: AT,
  durationMs: 60_000,
  endDate: LATER,
  freshTokens: 18,
  harness: 'Codex',
  lineDelta: 5,
  linesAdded: 4,
  linesDeleted: 1,
  model: 'gpt-5',
  models: ['gpt-5', 'gpt-5-mini'],
  modelSegments: [segment('gpt-5'), segment('gpt-5-mini')],
  name: 'A Session',
  origin: 'human',
  partial: true,
  project: 'project',
  projectGroupId: 'group',
  projectSourceId: 'source',
  provider: 'OpenAI',
  rawProject: 'raw',
  rtkCommandCount: 3,
  rtkInputTokens: 100,
  rtkOutputTokens: 40,
  rtkSavedTokens: 60,
  sessionLabel: 'A Session ~ ↳ ? (usage unavailable)',
  source: {
    artifactPath: '/fixture/artifact',
    delegatedSessions: [{ harness: 'codex', sourceSessionId: 'delegated' }],
    harnessKey: 'codex',
    launchMode: 'exec',
    machineId: 'machine-a',
    machineLabel: 'Machine A',
    parentSourceSessionId: 'parent',
    rootSourceSessionId: null,
    sourcePath: '/fixture/source',
    sourceSessionId: 'session',
    vcs: VCS,
  },
  status: 'active',
  subagent: true,
  titleSource: 'ai',
  tokCr: 2,
  tokCw: 4,
  tokenTotal: 20,
  tokIn: 6,
  tokOut: 8,
  tools: 1,
  turns: 2,
  usageUnavailable: true,
};

const REMOVED = '(removed)';
/** What each member is changed to, one at a time. */
const VALUES = [REMOVED, null, true, false, 0, 1, 1.5, -1, 9_007_199_254_740_992, '', 'text', AT, [], ['text'], {}];

/** Every member of the row, down to those of its first branch, request and segment. */
const placesOf = (value, place = []) => {
  if (value === null || typeof value !== 'object') {
    return [place];
  }
  const entries = Array.isArray(value) ? Object.entries(value).slice(0, 1) : Object.entries(value);
  return [
    ...(place.length > 0 ? [place] : []),
    ...entries.flatMap(([name, member]) => placesOf(member, [...place, name])),
  ];
};

const changed = (row, edits) => {
  const copy = structuredClone(row);
  for (const [place, value] of edits) {
    const names = [...place];
    const last = names.pop();
    const parent = names.reduce((object, name) => object[name], copy);
    if (value === REMOVED && Array.isArray(parent)) {
      parent.splice(Number(last), 1);
    } else if (value === REMOVED) {
      delete parent[last];
    } else {
      parent[last] = value;
    }
  }
  return copy;
};

const isObject = (value) => typeof value === 'object' && value !== null;

const sealed = (row) => {
  const identity = isObject(row.source) ? mergeRowIdentity(row, row.source) : { rowKey: '', sourceFingerprint: '' };
  const content = { ...row, ...identity };
  return { ...content, contentHash: usageContentHash(content) };
};

/** As a version from before the source control context sealed it. */
const sealedBeforeVcs = (row) => {
  const { vcs: _vcs, ...source } = row.source;
  const content = { ...row, source, rowKey: mergeRowIdentity(row, source).rowKey };
  content.sourceFingerprint = usageContentHash({
    activeDate: row.activeDate,
    date: row.date,
    endDate: row.endDate,
    harness: row.harness,
    model: row.model,
    models: row.models ?? [],
    name: row.name,
    project: row.project,
    provider: row.provider,
    sourcePath: source.sourcePath ?? source.artifactPath ?? null,
    tokenTotal: row.tokenTotal,
  });
  return { ...content, contentHash: usageContentHash(content) };
};

const isValid = (row) => isSerializedMergeRow(JSON.parse(JSON.stringify(sealed(row))));

const vcs = (...edits) => edits.map(([place, value]) => [['source', 'vcs', ...place], value]);
const url = (value) => vcs([['repository', 'webUrl'], value]);
const requestUrl = (value) =>
  vcs([['pullRequests', '0', 'url'], value], [['pullRequests', '1', 'url'], 'https://z.test/']);
const repository = (host, ownerPath, webUrl, branches = []) =>
  vcs(
    [['repository'], { host, ownerPath, provenance: 'local-derived', webUrl }],
    [['branches'], branches],
    [['headCommit'], null],
  );
const segments = (...given) => [
  [['modelSegments'], given],
  [['models'], given.map(({ model }) => model)],
];

/** A context of this many bytes, with characters that are more than one byte and names of the longest size. */
const contextOf = (bytes) => {
  const context = structuredClone(VCS);
  const name = 'é'.repeat(200);
  const webUrl = `https://github.com/fixture/project/tree/${encodeURIComponent(name)}`;
  context.branches = Array.from({ length: 32 }, () => branch(name, { webUrl }));
  context.pullRequests = Array.from({ length: 8 }, (_, index) => request(index + 1));
  const size = () => new TextEncoder().encode(JSON.stringify(context)).byteLength;
  for (const one of context.pullRequests) {
    one.url += 'a'.repeat(Math.min(1900, bytes - size()));
  }
  if (size() !== bytes) {
    throw new Error(`The context has ${size()} bytes.`);
  }
  return [[['source', 'vcs'], context]];
};

/** What takes more than one member, or a value of its own. */
const CHANGES = [
  [],
  [[['sessionLabel'], 'A Session']],
  [[['sessionLabel'], 'A Session ~']],
  [
    [['partial'], false],
    [['sessionLabel'], 'A Session ↳ ? (usage unavailable)'],
  ],
  [
    [['origin'], REMOVED],
    [['originProvenance'], 'origin-absent'],
  ],
  [[['originProvenance'], 'origin-absent']],
  [[['origin'], 'classifier']],
  [[['titleSource'], 'first-prompt']],
  [[['status'], 'deleted']],
  [
    [['endDate'], null],
    [['activeDate'], AT],
  ],
  [[['endDate'], null]],
  [
    [['date'], null],
    [['endDate'], null],
    [['activeDate'], null],
  ],
  [
    [['activeDate'], '2026-06-01T12:01:00+02:00'],
    [['endDate'], '2026-06-01T12:01:00+02:00'],
  ],
  [
    [['activeDate'], '2026-06-01'],
    [['endDate'], '2026-06-01'],
  ],
  // Sessions whose clock was wrong.
  ...['+010000-01-01T00:00:00.000Z', '-000001-12-31T23:59:59.999Z', '+002026-06-01T12:01:00.000Z'].map((at) => [
    [['activeDate'], at],
    [['endDate'], at],
  ]),
  [...vcs([['headCommit', 'observedAt'], '+010000-01-01T00:00:00.000Z'])],
  [
    [['tokIn'], 7],
    [['freshTokens'], 19],
    [['tokenTotal'], 21],
  ],
  [[['freshTokens'], 19]],
  [[['tokenTotal'], 21]],
  [
    [['lineDelta'], null],
    [['linesAdded'], null],
    [['linesDeleted'], null],
  ],
  [
    [['lineDelta'], 4],
    [['linesDeleted'], null],
  ],
  [[['lineDelta'], null]],
  [
    [['lineDelta'], 0],
    [['linesAdded'], null],
    [['linesDeleted'], null],
  ],
  [[['unknown'], 1]],
  [[['source', 'unknown'], null]],
  [[['models'], ['gpt-5']]],
  [[['models'], ['gpt-5-mini', 'gpt-5']]],
  [
    [['models'], ['gpt-5', 'gpt-5']],
    [['modelSegments'], REMOVED],
  ],
  [[['models'], REMOVED]],
  [[['modelSegments'], REMOVED]],
  [
    [['models'], REMOVED],
    [['modelSegments'], REMOVED],
  ],
  [
    [['models'], ['gpt-5', '']],
    [['modelSegments'], REMOVED],
  ],
  segments(segment('gpt-5'), segment('gpt-5-mini', { costKnown: false })),
  [...segments(segment('gpt-5'), segment('gpt-5-mini', { costKnown: false })), [['costKnown'], false]],
  [
    ...segments(
      segment('gpt-5', { tokCr: 2, tokCw: 4, tokIn: 6, tokOut: 8 }),
      segment('none', { costKnown: false, tokCr: 0, tokCw: 0, tokIn: 0, tokOut: 0 }),
    ),
  ],
  segments(segment('gpt-5', { costApprox: 0.3 }), segment('gpt-5-mini')),
  [
    ...segments(segment('gpt-5', { costApprox: 0.1 }), segment('gpt-5-mini', { costApprox: 0.2 })),
    [['costApprox'], 0.3],
  ],
  segments(segment('gpt-5'), segment('gpt-5')),
  segments(
    ...Array.from({ length: 65 }, (_, index) =>
      segment(index === 0 ? 'gpt-5' : `m${index}`, { costApprox: 0, tokCr: 0, tokCw: 0, tokIn: 0, tokOut: 0 }),
    ),
  ),
  [[['source', 'delegatedSessions'], [{ harness: 'codex', sourceSessionId: 'a', more: 1 }]]],
  [[['source', 'delegatedSessions'], [{ harness: 'claude', sourceSessionId: 'a' }]]],
  [[['source', 'machineLabel'], '']],
  [[['source', 'sourcePath'], REMOVED]],
  [
    [['name'], 'Names é, 😀 "q" \\ \u2028'],
    [['sessionLabel'], 'Names é, 😀 "q" \\ \u2028'],
  ],
  [[['source', 'vcs'], REMOVED]],
  contextOf(64 * 1024),
  contextOf(64 * 1024 + 1),
  vcs([['partial'], true], [['branches', '0', 'webUrl'], null]),
  vcs([['branches', '0', 'webUrl'], null]),
  vcs([['branches', '0', 'webUrl'], 'https://github.com/fixture/project/tree/other']),
  vcs([['branches'], [branch('a', { firstObservedAt: LATER }), branch('b')]]),
  vcs([['branches'], [branch('a', { firstObservedAt: null }), branch('b')]]),
  vcs([['branches'], [branch('a', { firstObservedAt: LATER, lastObservedAt: AT })]]),
  vcs([['branches'], [branch('a b#c?d%', { webUrl: 'https://github.com/fixture/project/tree/a%20b%23c%3Fd%25' })]]),
  vcs([['branches'], [branch("a'()*!~é", { webUrl: "https://github.com/fixture/project/tree/a'()*!~%C3%A9" })]]),
  vcs([['branches'], [branch('a'.repeat(256))]]),
  vcs([['branches'], [branch('a'.repeat(257))]]),
  vcs([['branches'], [branch('a\tb', { webUrl: null })]], [['partial'], true]),
  vcs([['branches'], [branch('a\u0085b', { webUrl: null })]], [['partial'], true]),
  vcs([['branches'], Array.from({ length: 32 }, (_, index) => branch(`b${index}`))]),
  vcs([['branches'], Array.from({ length: 33 }, (_, index) => branch(`b${index}`))]),
  vcs([['branches'], [branch('../up', { webUrl: 'https://github.com/fixture/project/up' })]]),
  vcs(
    [['headCommit', 'hash'], 'a'.repeat(65)],
    [['headCommit', 'webUrl'], `https://github.com/fixture/project/commit/${'a'.repeat(65)}`],
  ),
  vcs([['headCommit', 'hash'], 'xyz'], [['headCommit', 'webUrl'], 'https://github.com/fixture/project/commit/xyz']),
  vcs([['headCommit'], null]),
  vcs([['pullRequests'], [request(2), request(1)]]),
  vcs([['pullRequests'], [request(1), request(1)]]),
  vcs([['pullRequests'], [request(1, { observedAt: LATER }), request(2)]]),
  vcs([['pullRequests'], [request(2, { observedAt: null }), request(1)]]),
  vcs([['pullRequests'], [request(1, { number: 0 })]]),
  vcs([['pullRequests'], [request(1, { number: null, repository: null })]]),
  vcs([['pullRequests'], Array.from({ length: 16 }, (_, index) => request(index + 10))]),
  vcs([['pullRequests'], Array.from({ length: 17 }, (_, index) => request(index + 10))]),
  vcs([['pullRequests'], [request(1, { url: 'https://github.com/B' }), request(1, { url: 'https://github.com/a' })]]),
  vcs([['pullRequests'], [request(1, { url: 'https://github.com/a' }), request(1, { url: 'https://github.com/B' })]]),
  vcs([
    ['pullRequests'],
    Array.from({ length: 16 }, (_, index) =>
      request(index + 10, { url: `https://github.com/${index + 10}${'a'.repeat(2025)}` }),
    ),
  ]),
  repository('github.com', 'fixture/project', 'https://github.com/fixture/project'),
  repository('GitHub.com', 'fixture/project', 'https://github.com/fixture/project'),
  repository('github.com', 'fixture/project', 'https://GitHub.com/fixture/project'),
  repository('github.com', 'fixture/project', null),
  repository('github.com', 'fix ture/pro#ject', 'https://github.com/fix%20ture/pro%23ject'),
  repository('github.com', '../project', 'https://github.com/project'),
  repository('git.fixture.test', 'fixture/project', null),
  repository('git.fixture.test', 'fixture/project', 'https://git.fixture.test/fixture/project'),
  repository('git fixture', 'fixture/project', null),
  repository('gitlab.com', 'group/sub/project', 'https://gitlab.com/group/sub/project', [
    branch('main', { webUrl: 'https://gitlab.com/group/sub/project/-/tree/main' }),
  ]),
  repository('gitlab.com', 'group/project', 'https://gitlab.com/group/project', [
    branch('main', { webUrl: 'https://gitlab.com/group/project/tree/main' }),
  ]),
  repository('git.fixture.test', 'fixture/project', null, [branch('main', { webUrl: null })]),
  vcs([['repository'], null], [['branches'], [branch('main', { webUrl: null })]], [['headCommit'], null]),
  vcs([['repository'], null]),
  ...[
    'http://github.com/fixture/project',
    'https://github.com:443/fixture/project',
    'https://github.com:8443/fixture/project',
    'https://github.com/fixture/./project',
    'https://github.com/fixture/project?',
    'https://github.com/fixture/project#',
    'https://github.com/fixture/project?a=1',
    'https://user@github.com/fixture/project',
    'https:github.com/fixture/project',
    'https:\\\\github.com\\fixture\\project',
    ' https://github.com/fixture/project ',
    'https://github.com/fix\tture/project',
    'HTTPS://github.com/fixture/project',
  ].map(url),
  ...[
    'https://github.com/a',
    'https://github.com',
    'https://github.com/a?q',
    'https://github.com/a#f',
    'https://user:word@github.com/a',
    'https://@github.com/a',
    'https://',
    'https:///github.com/a',
    'https://bücher.test/a',
    'https://xn--/a',
    'https://a..b/a',
    'https://1.2.3/a',
    'https://1.2.3.4.5/a',
    'https://256.1.1.1/a',
    'https://[::1]/a',
    'https://[::1/a',
    'https://git hub.com/a',
    'https://git%20hub.com/a',
    'https://github.com:99999/a',
    'https://github.com/é',
    'https://github.com/%zz',
    'ftp://github.com/a',
    'javascript:alert(1)',
    '//github.com/a',
    `https://github.com/${'a'.repeat(2029)}`,
    `https://github.com/${'a'.repeat(2030)}`,
  ].map(requestUrl),
];

/** Texts whose digests are those of the version that wrote them, down to a title that was cut inside a character. */
const texts = [
  ROW,
  changed(ROW, [
    [['name'], `Cut ${'😀'.slice(0, 1)}`],
    [['sessionLabel'], `Cut ${'😀'.slice(0, 1)}`],
  ]),
  changed(ROW, [
    [['name'], `Cut ${'😀'.slice(1)} \ufdd0`],
    [['sessionLabel'], `Cut ${'😀'.slice(1)} \ufdd0`],
    [['rtkSavedTokens'], 0],
  ]),
  changed(ROW, [
    [['source', 'sourceSessionId'], null],
    [['source', 'sourcePath'], REMOVED],
    [['rtkInputTokens'], REMOVED],
  ]),
  changed(ROW, [
    [['source', 'machineLabel'], `Name ${'😀'.slice(0, 1)}`],
    [['costApprox'], 1e-7],
    [['modelSegments'], REMOVED],
  ]),
].map((row) => {
  const before = JSON.parse(JSON.stringify(sealedBeforeVcs(row)));
  const savings = rtkSavingsFromRow(row);
  const { row: migrated } = migrateLegacySerializedMergeRow(before) ?? { row: null };
  return {
    text: JSON.stringify(sealed(row)),
    isValid: isValid(row),
    beforeVcs: JSON.stringify(before),
    migrated: migrated && JSON.stringify(migrated),
    savings: savings ? { contentHash: enrichmentContentHash(savings), json: JSON.stringify(savings) } : null,
  };
});

/** Names of branches and repositories that were cut inside a character. No address is made of one. */
const half = '😀'.slice(0, 1);
const cuts = [
  vcs([['branches'], [branch(half, { webUrl: null })]], [['partial'], true]),
  vcs([['branches'], [branch(half, { webUrl: 'https://github.com/fixture/project/tree/%EF%BF%BD' })]]),
  vcs([['repository'], null], [['branches'], [branch(half, { webUrl: null })]], [['headCommit'], null]),
  repository('git.fixture.test', `fixture/${half}`, null, [branch(half, { webUrl: null })]),
  repository('github.com', `fixture/${half}`, 'https://github.com/fixture/%EF%BF%BD'),
  repository('github.com', `fixture/${half}`, null),
]
  .map((change) => changed(ROW, change))
  .map((row) => ({ text: JSON.stringify(sealed(row)), isValid: isValid(row) }));

const places = placesOf(ROW);
const verdicts = Object.fromEntries(
  places.map((place) => [
    place.join(' '),
    VALUES.map((value) => (isValid(changed(ROW, [[place, value]])) ? '1' : '0')).join(''),
  ]),
);
const changes = CHANGES.map((change) => ({ change, isValid: isValid(changed(ROW, change)) }));
await Bun.write(
  path.join(import.meta.dir, 'usage-rows.json'),
  `${JSON.stringify({ row: ROW, removed: REMOVED, values: VALUES, verdicts, changes, texts, cuts }, null, 1)}\n`,
);
