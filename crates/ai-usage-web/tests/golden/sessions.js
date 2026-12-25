/**
 * Writes `sessions.json`, one item per line, from the TypeScript application:
 * `bun crates/ai-usage-web/tests/golden/sessions.js`.
 *
 * Its stores take synthetic Sessions through the publication of the reference, and the handler of `/rpc` answers
 * questions about them. The answers are written as the Rust server sends them: without the envelope of oRPC. Each
 * store is in a directory made for the run and removed after it.
 *
 * The makers of rows and stores are exported: a comparison of two running servers builds larger stores from them.
 */
import { Database } from 'bun:sqlite';
import { createHash } from 'node:crypto';
import { chmod, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { shortened, telling, toldEvents } from './orpc.js';

// A time without an offset is one of the machine. The tests of the Rust server are in this zone too.
process.env.TZ = 'America/New_York';

const root = path.resolve(import.meta.dir, '../../../..');
const load = (file) => import(path.join(root, file));

/** The instant every question is asked at. */
export const CLOCK = Date.parse('2026-07-15T12:00:00.000Z');
const ORIGIN = 'http://127.0.0.1:3000';
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

const HARNESSES = [
  { key: 'codex', label: 'Codex', model: 'gpt-5.4', provider: 'Codex API' },
  { key: 'claude-code', label: 'Claude Code', model: 'claude-opus-4-6', provider: 'Anthropic' },
  { key: 'opencode', label: 'OpenCode', model: 'kimi-k2', provider: 'Moonshot (OC)' },
  { key: 'cursor', label: 'Cursor', model: 'composer-1', provider: 'cursor' },
];
const MACHINES = [
  { id: 'machine-a', label: 'Machine A' },
  { id: 'machine-b', label: 'machine b' },
  { id: 'machine-c', label: 'Élan Machine' },
];
/** Titles that orders, searches and encoders treat differently. */
export const TITLES = [
  'Refactor the parser',
  'refactor the parser',
  'REFACTOR THE PARSER',
  'Éléphant rose',
  'elephant gris',
  'Zebra',
  'apple',
  'Apple',
  'äpfel',
  'Ωmega ΣΊΣΥΦΟΣ',
  'σίσυφος',
  'İstanbul notes',
  'istanbul notes',
  'ıslak',
  '日本語のセッション',
  '会議の記録',
  'Ship it 🚀 now',
  '👩‍💻 pairing',
  'He said "no" and \'maybe\'',
  'back\\slash and /slash',
  'tab\there',
  'line\nbreak',
  'bell\u0007 and escape\u001b[0m',
  'e\u0301 combining',
  'é composed',
  'ǅungla',
  'ß straße',
  'STRASSE',
  '  padded  ',
  '',
  '100% _done_',
  'a',
  'B',
  'c',
  'D',
];
const TOKENS = [0, 1, 10, 10, 250, 250, 4000, 125_000];
const COSTS = [0, 0.5, 0.5, 1.25, 3.75, 3.75, 12.000_000_000_000_002, 0.1 + 0.2];

/** A sequence that depends on its seed alone. */
export const sequence = (seed) => {
  let state = seed % 2_147_483_647;
  return (limit) => {
    state = (state * 48_271) % 2_147_483_647;
    return state % limit;
  };
};

const pick = (items, next) => items[next(items.length)];

const VCS = {
  branches: [
    {
      firstObservedAt: '2026-06-01T10:00:00.000Z',
      lastObservedAt: '2026-06-01T11:00:00.000Z',
      name: 'feature/reads',
      provenance: 'harness-recorded',
      webUrl: null,
    },
  ],
  headCommit: null,
  partial: false,
  pullRequests: [],
  repository: null,
};

/** Members that are there under a condition only. */
const when = (condition, members) => (condition ? members : {});

/** What is unusual about a member of a campaign. */
const traits = (campaign, member, variant) => {
  const fork = campaign.harness.key === 'codex' && member > 0 && variant % 5 === 0;
  const segmented = !fork && variant % 6 === 2;
  return {
    // The reference refuses to publish a classifier whose campaign has no root.
    classifier: member > 0 && !fork && !campaign.orphan && variant % 4 === 1,
    fork,
    segmented,
    unavailable: fork || variant % 23 === 9,
    unpriced: segmented && variant % 12 === 2,
  };
};

/** One Session as a collector gives it. `variant` chooses what is unusual about it. */
const session = ({ index, variant, next, projects, campaign, member }) => {
  const harness = campaign.harness;
  const machine = campaign.machine;
  const start =
    Date.parse('2026-06-01T00:00:00.000Z') + next(40 * 24) * 60 * MINUTE + (variant % 7 === 0 ? 0 : next(60) * MINUTE);
  const length = [0, MINUTE, 30 * MINUTE, 30 * MINUTE, 3 * 60 * MINUTE, 2 * DAY][next(6)];
  const dates = [
    { date: new Date(start), endDate: new Date(start + length) },
    { date: new Date(start), endDate: new Date(start + length) },
    { date: new Date(start), endDate: new Date(start + length) },
    { date: null, endDate: null },
    { date: new Date(start), endDate: null },
    { date: null, endDate: new Date(start) },
    { date: new Date(start + length), endDate: new Date(start) },
  ][variant % 17 < 7 ? variant % 17 : 0];
  const { classifier, fork, segmented, unavailable, unpriced } = traits(campaign, member, variant);
  const tokens = fork ? [0, 0, 0, 0] : [pick(TOKENS, next), pick(TOKENS, next), pick(TOKENS, next), pick(TOKENS, next)];
  const cost = fork ? 0 : pick(COSTS, next);
  // A segment without a price holds tokens: one without any is priced by definition.
  const [tokIn, tokCr, tokCw] = [tokens[0], tokens[2], tokens[3]];
  const tokOut = unpriced && tokens[1] === 0 ? 10 : tokens[1];
  const second = `${harness.model}-mini`;
  const project = projects[next(projects.length)];
  const sourceSessionId = `${harness.key}-session-${index}`;
  return {
    ...when(variant % 19 === 3, { ambiguous: true }),
    calls: pick([0, 1, 3, 3, 40], next),
    costActual: variant % 5 === 3 ? null : cost / 2,
    costApprox: cost,
    costKnown: !unpriced,
    ...when(variant % 4 !== 0, { costQuota: variant % 4 === 1 ? null : cost * 2 }),
    ...dates,
    durationMs: variant % 9 === 4 ? null : pick([0, 1500, 1500, 90_000, 7_200_000], next),
    harness: harness.label,
    linesAdded: variant % 8 === 5 ? null : pick([0, 3, 3, 120], next),
    linesDeleted: variant % 8 === 5 || variant % 8 === 6 ? null : pick([0, 3, 40], next),
    model: harness.model,
    ...when(segmented, {
      modelSegments: [
        { costApprox: cost, costKnown: true, model: harness.model, tokCr, tokCw, tokIn, tokOut: 0 },
        { costApprox: 0, costKnown: !unpriced, model: second, tokCr: 0, tokCw: 0, tokIn: 0, tokOut },
      ],
      models: [harness.model, second],
    }),
    name: TITLES[(index * 7 + variant) % TITLES.length],
    ...when(classifier, { origin: 'classifier' }),
    ...when(member > 0 && !classifier && variant % 3 === 0, { origin: 'subagent', subagent: true }),
    ...when(member === 0 && variant % 10 === 7, { origin: 'human' }),
    ...when(member === 0 && variant % 10 === 8, { originProvenance: 'origin-absent' }),
    ...when(variant % 13 === 6, { partial: true }),
    project: project.label,
    ...when(project.group !== null, { projectGroupId: project.group, rawProject: project.raw }),
    provider: harness.provider,
    ...when(variant % 7 === 1, {
      rtkCommandCount: 1 + next(9),
      rtkInputTokens: 900,
      rtkOutputTokens: 100,
      rtkSavedTokens: pick([0, 800, 800], next),
    }),
    source: {
      harnessKey: harness.key,
      ...when(variant % 31 === 11, { launchMode: 'exec' }),
      machineId: machine.id,
      machineLabel: machine.label,
      ...when(member > 0, { parentSourceSessionId: campaign.parent }),
      rootSourceSessionId: member === 0 && variant % 3 === 0 ? null : campaign.root,
      sourceSessionId: member === 0 ? campaign.root : sourceSessionId,
      ...when(variant % 11 === 10, { vcs: VCS }),
    },
    ...when(variant % 6 === 5, { titleSource: pick(['ai', 'first-prompt', 'agent-role', 'id', 'desktop'], next) }),
    tokCr,
    tokCw,
    tokIn,
    tokOut,
    tools: pick([0, 2, 2, 55], next),
    turns: pick([0, 1, 1, 12], next),
    ...when(unavailable, { usageUnavailable: true }),
  };
};

/**
 * About `count` Sessions in campaigns of one to four: roots with children, children whose parent or root was never
 * read, classifiers, forks without usage of their own, and values that tie under every sort.
 */
export const makeSessions = ({ count, projectCount = 6, seed = 20_261_224 }) => {
  const next = sequence(seed);
  const projects = Array.from({ length: projectCount }, (_, index) => ({
    group: index % 3 === 0 ? `group:project-${index % 6}` : null,
    label:
      index % 3 === 0
        ? `Project ${index % 6} — grouped`
        : ['zeta', 'Alpha', 'élan', 'beta'][index % 4] + (index < 6 ? '' : `-${index}`),
    raw: `project-${index}`,
  }));
  const sessions = [];
  for (let campaignIndex = 0; sessions.length < count; campaignIndex += 1) {
    const children = [0, 0, 0, 1, 0, 0, 2, 0, 1, 3][campaignIndex % 10];
    const harness = HARNESSES[next(HARNESSES.length)];
    const rootId = `${harness.key}-root-${campaignIndex}`;
    const orphan = children > 0 && campaignIndex % 13 === 3;
    const campaign = { harness, machine: MACHINES[next(MACHINES.length)], orphan, parent: rootId, root: rootId };
    // A campaign in thirteen has no root: its members name a Session that was never read.
    if (!orphan) {
      sessions.push(session({ campaign, index: sessions.length, member: 0, next, projects, variant: campaignIndex }));
    }
    // The same source Session read twice, under two titles: a lookup by source finds several.
    if (children === 0 && campaignIndex % 41 === 9) {
      const twin = session({ campaign, index: sessions.length, member: 0, next, projects, variant: campaignIndex });
      sessions.push({
        ...twin,
        name: `${twin.name} again`,
        source: { ...twin.source, rootSourceSessionId: `${rootId}-other` },
      });
    }
    for (let member = 1; member <= children; member += 1) {
      const parent = member === 3 ? `${harness.key}-session-${sessions.length - 1}` : rootId;
      sessions.push(
        session({
          campaign: { ...campaign, parent: orphan && member === 2 ? `ghost-${campaignIndex}` : parent },
          index: sessions.length,
          member,
          next,
          projects,
          variant: campaignIndex * 3 + member * 5,
        }),
      );
    }
  }
  return sessions;
};

const support = (sessionCount, generatedAt) => ({
  analytics: {
    averageDurationMs: null,
    byHarness: [],
    byModel: [],
    byProvider: [],
    costPer100Lines: null,
    durationMs: 0,
    durationRows: 0,
    lineCount: 0,
    linesA: 0,
    linesD: 0,
    meanCost: 0,
    medianCost: 0,
    pricedCount: 0,
    recentSessions: 0,
    sessionCount,
    tools: 0,
    totalCost: 0,
    turns: 0,
    unpricedCount: 0,
  },
  filters: { limit: 2, minTokens: 0, project: null, since: null, sort: 'date' },
  generatedAt,
  omittedRows: 0,
  timeZone: 'America/New_York',
  warnings: [{ message: 'warning' }],
});

/** Publishes `sessions` as `revision` into the store at `dbPath`, which is made when it is not there. */
export const publish = async ({ dbPath, sessions, revision, publishedAt, expiresAt }) => {
  const [{ publishServedReportRevision, updateUsageMachineLabel }, { serializeUsageRow }, { runPromise }] =
    await Promise.all([
      load('packages/usage-store/src/writer.ts'),
      load('packages/report-core/src/report-data.ts'),
      load('node_modules/effect/dist/Effect.js'),
    ]);
  await mkdir(path.dirname(dbPath), { mode: 0o700, recursive: true });
  const generatedAt = new Date(publishedAt).toISOString();
  await runPromise(
    updateUsageMachineLabel({
      dbPath,
      machine: MACHINES[0],
      updatedAt: new Date(Date.parse('2026-06-01T00:00:00.000Z')),
    }),
  );
  const rows = sessions.map(serializeUsageRow);
  await runPromise(
    publishServedReportRevision({
      assemble: () => ({
        configFingerprint: 'c'.repeat(64),
        generatedAt,
        projectAliases: [],
        projectGroupConfigs: [],
        rows,
        sourceAuthorities: rows.map((row) =>
          row.source.machineId === MACHINES[0].id ? 'local-observed' : 'portable-opaque',
        ),
        support: support(rows.length, generatedAt),
      }),
      dbPath,
      expiresAt,
      now: publishedAt,
      revision,
    }),
  );
  await chmod(dbPath, 0o600);
};

/** The Sessions that the campaign with the most of them shows below its root, the last active first. */
const CHILDREN = `SELECT ordinal FROM served_report_rows
  WHERE campaign_root = 0 AND campaign_key =
    (SELECT campaign_key FROM served_report_rows WHERE campaign_root = 1 ORDER BY campaign_total_count DESC, ordinal LIMIT 1)
  ORDER BY sort_date DESC, ordinal`;
const changedRow = (change, row) => `UPDATE served_report_rows SET row_json = ${change} WHERE ordinal = ${row}`;

/** What a store is changed into after its publication: what no version writes. `:row` is the ordinal of a Session. */
export const DAMAGES = {
  'a row that is no JSON': "UPDATE served_report_rows SET row_json = '{' WHERE ordinal = :row",
  'a member of a wrong type':
    "UPDATE served_report_rows SET row_json = json_set(row_json, '$.calls', 'three') WHERE ordinal = :row",
  'totals that do not add up':
    "UPDATE served_report_rows SET row_json = json_set(row_json, '$.tokenTotal', json_extract(row_json, '$.tokenTotal') + 1) WHERE ordinal = :row",
  'a count of rows that is wrong': 'UPDATE served_report_revisions SET row_count = row_count + 1',
  'a projection of an older version': 'UPDATE served_report_revisions SET projection_schema_version = 17',
  'a campaign count that is wrong':
    'UPDATE served_report_rows SET campaign_total_count = campaign_total_count + 1 WHERE ordinal = (SELECT MIN(ordinal) FROM served_report_rows WHERE campaign_total_count > 1)',
  'a capture fingerprint that is none': "UPDATE served_report_revisions SET capture_fingerprint = 'broken'",
  'no support': 'DELETE FROM served_report_support',
  'a store of a newer version': 'PRAGMA user_version = 6',
  'a member the schema does not know':
    "UPDATE served_report_rows SET row_json = json_set(row_json, '$.surprise', 1) WHERE ordinal = :row",
  'segments of no row':
    'UPDATE served_session_model_segments SET ordinal = ordinal + 1000000 WHERE ordinal = (SELECT MIN(ordinal) FROM served_session_model_segments)',
  'a number without an end':
    "UPDATE served_report_rows SET row_json = substr(row_json, 1, instr(row_json, '\"costApprox\":') + 12) || '1e400' || substr(row_json, instr(row_json, ',\"costKnown\"')) WHERE ordinal = :row",
  'a child whose list of models is empty': changedRow(
    "json_set(row_json, '$.modelSegments', json('[]'))",
    `(SELECT ordinal FROM (${CHILDREN}) JOIN served_report_rows USING (ordinal) WHERE json_extract(row_json, '$.costApprox') > 0 LIMIT 1)`,
  ),
  // Each would be the first of its campaign to begin, if the end did not take the start with it.
  'a child whose end is no instant': changedRow(
    "json_set(row_json, '$.date', '2026-01-01T00:00:00.000Z', '$.endDate', 'broken')",
    `(${CHILDREN} LIMIT 1)`,
  ),
  'a child whose end is a number': changedRow(
    "json_set(row_json, '$.date', '2026-01-01T00:00:00.000Z', '$.endDate', 17)",
    `(${CHILDREN} LIMIT 1)`,
  ),
  'a second child that is no JSON': changedRow("'{'", `(${CHILDREN} LIMIT 1 OFFSET 1)`),
  'a Session that stands for a campaign under another name': changedRow(
    "json_set(row_json, '$.rowId', 'another', '$.campaignTotalCount', 2)",
    ':row',
  ),
  'rows that no page of 200 holds':
    "UPDATE served_report_rows SET row_json = json_set(row_json, '$.source.sourcePath', hex(zeroblob(40000)))",
};

/** A copy of the store at `from` with one damage, at `to`. */
export const damaged = async ({ from, to, statement, row }) => {
  await mkdir(path.dirname(to), { mode: 0o700, recursive: true });
  const source = new Database(from, { readonly: true });
  await Bun.write(to, source.serialize());
  source.close(true);
  await chmod(to, 0o600);
  const database = new Database(to);
  database.run(statement.replaceAll(':row', String(row)));
  database.close(true);
};

const REVISION = 'revision-current';
const filters = (change = {}) => ({ fields: {}, harness: [], machine: [], query: '', ...change });
const query = (change = {}) => ({
  cursor: null,
  filters: filters(),
  pageSize: 3,
  range: { from: null, to: null },
  revision: REVISION,
  sort: [{ desc: true, id: 'date' }],
  ...change,
});
const SORTS = [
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

const CURSOR_OFFSET = /\.[0-9a-z]+$/;

/** Each rule of the four reads once. `known` names rows, campaigns and sources of the store asked. */
const questionsOf = (known) => {
  const page = (change) => ['page', query(change)];
  const broken = (change) => {
    const body = query();
    change(body);
    return ['page', body];
  };
  const source = { harness: known.source.harness, machineId: known.source.machineId, sourceSessionId: known.source.id };
  return [
    ...SORTS.flatMap((id) => [page({ sort: [{ desc: false, id }] }), page({ sort: [{ desc: true, id }] })]),
    page({
      pageSize: 2,
      sort: [
        { desc: true, id: 'subagent' },
        { desc: false, id: 'session' },
        { desc: true, id: 'cost' },
      ],
    }),
    page({ filters: filters({ harness: [' Codex ', 'Codex', 'Cursor'] }) }),
    page({ filters: filters({ harness: ['codex'] }) }),
    page({ filters: filters({ machine: ['machine-b', 'unknown'] }) }),
    ...[['human'], ['subagent'], ['classifier'], [' human ', 'classifier'], []].map((origin) =>
      page({ filters: filters({ origin }) }),
    ),
    page({ filters: filters({ fields: { campaign: known.campaign } }) }),
    page({ filters: filters({ fields: { provider: 'Moonshot (OC)' } }) }),
    page({ filters: filters({ fields: { provider: 'Moonshot · via OpenCode' } }) }),
    page({ filters: filters({ fields: { model: ['gpt-5.4-mini', ' gpt-5.4 '] } }) }),
    page({ filters: filters({ fields: { project: 'group:project-0' } }) }),
    page({ filters: filters({ fields: { project: 'Project 0 — grouped' } }) }),
    page({ filters: filters({ fields: { model: 'unknown', project: ['zeta', 'alpha'] } }) }),
    ...[
      { hour: 0, weekday: 0 },
      { hour: 23, weekday: 6 },
      { hour: 20, weekday: 2 },
    ].map((localTimeCell) => page({ filters: filters({ localTimeCell }), pageSize: 200 })),
    page({ range: { from: '2026-06-10T00:00:00.000Z', to: '2026-06-20T00:00:00.000Z' } }),
    page({ range: { from: '2026-06-20T00:00:00.000Z', to: null } }),
    page({ range: { from: null, to: '2026-06-10T00:00:00.000Z' } }),
    page({ range: { from: '+010000-01-01T00:00:00.000Z', to: null } }),
    ...[
      'REFACTOR',
      ' Refactor  THE ',
      'é',
      'e\u0301',
      'σ',
      'ς',
      'Σ',
      'İ',
      'i\u0307',
      'ı',
      '日本',
      '🚀',
      '"',
      '%',
      '_',
      '\\',
      'ß',
      'SS',
      '\t',
      'machine b',
      'zzz-nothing',
      'İ'.repeat(512),
      'a'.repeat(512),
    ].map((text) => page({ filters: filters({ query: text }), sort: [{ desc: false, id: 'session' }] })),
    ...[1, 200].map((pageSize) => page({ pageSize })),
    page({ cursor: known.cursor }),
    page({ cursor: known.cursor, pageSize: 4 }),
    page({ cursor: known.cursor.replace(CURSOR_OFFSET, '.zzzz') }),
    page({ cursor: known.cursor.replace(CURSOR_OFFSET, `.${'z'.repeat(40)}`) }),
    page({ cursor: known.cursor.replace(CURSOR_OFFSET, '.0') }),
    page({ cursor: 'sq1.0123456789abcdef.3' }),
    page({ cursor: 'nope' }),
    page({ cursor: `sq1.${'f'.repeat(16)}.${'z'.repeat(4075)}` }),
    ...['revision-unknown', 'revision-retained', 'revision-expired', 'r'.repeat(160)].flatMap((revision) => [
      page({ revision }),
      ['lookup', { revision, rowId: known.row }],
      ['neighbors', { query: query({ revision }), rowId: known.row }],
      ['campaign-children', { campaignKey: known.campaign, query: query({ revision }) }],
    ]),
    ['campaign-children', { campaignKey: known.campaign, query: query({ pageSize: 2 }) }],
    [
      'campaign-children',
      { campaignKey: known.campaign, query: query({ filters: filters({ origin: ['classifier'] }) }) },
    ],
    ['campaign-children', { campaignKey: known.orphans, query: query() }],
    ['campaign-children', { campaignKey: known.alone, query: query() }],
    ['campaign-children', { campaignKey: 'machine-a:codex:no-such-root', query: query() }],
    ['campaign-children', { campaignKey: known.campaign.toUpperCase(), query: query() }],
    ['neighbors', { query: query(), rowId: known.row }],
    ['neighbors', { query: query({ sort: [{ desc: false, id: 'session' }] }), rowId: known.row }],
    ['neighbors', { query: query({ filters: filters({ query: 'zzz-nothing' }) }), rowId: known.row }],
    ['neighbors', { query: query(), rowId: known.first }],
    ['neighbors', { query: query(), rowId: 'session-row-v1:0000000000000000' }],
    ['lookup', { revision: REVISION, rowId: known.row }],
    ['lookup', { revision: REVISION, rowId: known.damaged }],
    ['lookup', { revision: REVISION, rowId: 'gone' }],
    ['lookup', { revision: REVISION, rowId: 'gone', source }],
    ['lookup', { revision: REVISION, rowId: known.row, source }],
    ['lookup', { revision: REVISION, rowId: 'gone', source: { ...source, harness: known.source.harnessKey } }],
    [
      'lookup',
      { revision: REVISION, rowId: 'gone', source: { ...source, sourceSessionId: ` ${source.sourceSessionId}` } },
    ],
    ['lookup', { revision: REVISION, rowId: 'gone', source: { ...source, sourceSessionId: known.twin } }],
    ['lookup', { revision: REVISION, rowId: 'gone', source: { ...source, sourceSessionId: 'no-such-session' } }],
    ['lookup', { revision: 'bad revision!', rowId: known.row }],
    // What the contract refuses, a rule at a time, then several at once.
    ...[
      (body) => (body.cursor = undefined),
      (body) => (body.filters = undefined),
      (body) => (body.extra = 1),
      (body) => (body.cursor = ''),
      (body) => (body.cursor = 7),
      (body) => (body.cursor = 'c'.repeat(4097)),
      (body) => (body.pageSize = 0),
      (body) => (body.pageSize = 201),
      (body) => (body.pageSize = 2.5),
      (body) => (body.pageSize = '3'),
      (body) => (body.pageSize = null),
      (body) => (body.revision = ''),
      (body) => (body.revision = 'bad revision!'),
      (body) => (body.revision = 'r'.repeat(161)),
      (body) => (body.revision = 7),
      (body) => (body.sort = []),
      (body) =>
        (body.sort = [
          { desc: true, id: 'date' },
          { desc: false, id: 'date' },
        ]),
      (body) => (body.sort = [{ desc: true, id: 'unknown' }]),
      (body) => (body.sort = [{ desc: 'yes', id: 'date' }]),
      (body) => (body.sort = [{ desc: true, extra: 1, id: 'date' }]),
      (body) => (body.sort = { desc: true, id: 'date' }),
      (body) => (body.sort = [...SORTS, 'date'].map((id) => ({ desc: false, id }))),
      (body) => (body.range = { from: '2026-06-20T00:00:00.000Z', to: '2026-06-10T00:00:00.000Z' }),
      (body) => (body.range = { from: '2026-06-20', to: null }),
      (body) => (body.range = { from: '2026-06-20T00:00:00Z', to: null }),
      (body) => (body.range = { from: '2026-02-30T00:00:00.000Z', to: null }),
      (body) => (body.range = { from: null }),
      (body) => (body.range = { extra: 1, from: null, to: null }),
      (body) => (body.range = null),
      (body) => (body.range = []),
      (body) => (body.filters = []),
      (body) => (body.filters.query = 'a'.repeat(513)),
      (body) => (body.filters.query = null),
      (body) => (body.filters.harness = ['Codex', '  ']),
      (body) => (body.filters.harness = Array.from({ length: 101 }, (_, index) => `h${index}`)),
      (body) => (body.filters.harness = ['a'.repeat(513)]),
      (body) => (body.filters.harness = 'Codex'),
      (body) => (body.filters.machine = ['machine-a', 3]),
      (body) => (body.filters.machine = undefined),
      (body) => (body.filters.origin = ['human', 'robot']),
      (body) => (body.filters.origin = null),
      (body) => (body.filters.extra = true),
      (body) => (body.filters.fields = null),
      (body) => (body.filters.fields.harness = 'Codex'),
      (body) => (body.filters.fields.campaign = []),
      (body) => (body.filters.fields.model = ' padded '),
      (body) => (body.filters.fields.project = ''),
      (body) => (body.filters.fields.provider = 'a'.repeat(513)),
      (body) => (body.filters.fields.provider = 4),
      (body) => (body.filters.fields.model = ['gpt-5.4', ' ']),
      (body) => (body.filters.localTimeCell = { hour: 24, weekday: 0 }),
      (body) => (body.filters.localTimeCell = { hour: 0, weekday: 7 }),
      (body) => (body.filters.localTimeCell = { hour: 1.5, weekday: 1 }),
      (body) => (body.filters.localTimeCell = { hour: 1 }),
      (body) => (body.filters.localTimeCell = { extra: 1, hour: 1, weekday: 1 }),
      (body) => (body.filters.localTimeCell = null),
      (body) => {
        body.pageSize = 0;
        body.revision = '';
        body.sort = [];
        body.cursor = 7;
        body.extra = 1;
        body.range = undefined;
      },
      (body) => {
        body.filters = {
          extra: true,
          fields: { campaign: '', unknown: 1 },
          harness: 'Codex',
          localTimeCell: { hour: 99 },
          machine: [1],
          origin: ['x'],
          query: 5,
        };
      },
    ].map(broken),
    ['campaign-children', { campaignKey: ' key ', query: query() }],
    ['campaign-children', { campaignKey: 'k'.repeat(513), query: query() }],
    ['campaign-children', { query: query() }],
    ['campaign-children', { campaignKey: '', extra: 1, query: { cursor: 1 } }],
    ['neighbors', { query: query(), rowId: ' row ' }],
    ['neighbors', { query: query(), rowId: 'r'.repeat(4097) }],
    ['neighbors', { query: query({ pageSize: 0 }), rowId: 1 }],
    ['lookup', { revision: ' r ', rowId: known.row }],
    ['lookup', { revision: REVISION }],
    ['lookup', { revision: REVISION, rowId: known.row, source: { harness: '', machineId: 'm', sourceSessionId: 's' } }],
    ['lookup', { revision: REVISION, rowId: known.row, source: { harness: 'h', machineId: 'm' } }],
    ['lookup', { revision: REVISION, rowId: known.row, source: null }],
    ['lookup', { more: 1, revision: '', rowId: 3, source: { extra: 2, harness: 1 } }],
    ...['[]', 'null', '"text"', '3', '{', '{"a":1,}'].flatMap((body) => [
      ['page', body],
      ['lookup', body],
    ]),
    ['page', JSON.stringify(query()).replace('"pageSize":3', '"pageSize":0,"pageSize":3')],
    ['page', JSON.stringify(query()).replace('"pageSize":3', '"pageSize":3.0')],
  ];
};

/** An answer this large is told by its digest. */
const MAXIMUM_WRITTEN_BYTES = 1200;

const lines = (items) => `[\n${items.map((item) => JSON.stringify(item)).join(',\n')}\n]`;

const main = async () => {
  const [
    { createWebRpcHttpHandler, handleWebRpcRequest },
    { runRevisionQueryForServer },
    { MAX_SESSION_QUERY_RESULT_BYTES },
    { canonicalJson },
    observability,
    registry,
    runtime,
    sinks,
    { resetSessionQueryTotalsCacheForTests },
  ] = await Promise.all([
    load('apps/web/src/lib/server/rpc/handler.server.ts'),
    load('apps/web/src/server/revision-query-runner.server.ts'),
    load('packages/report-core/src/report-budgets.ts'),
    load('packages/report-core/src/delegation-request.ts'),
    load('apps/web/src/server/web-read-observability.server.ts'),
    load('apps/web/src/lib/server/observability/web-read-runtime-registry.server.ts'),
    load('packages/effect-runtime/src/index.ts'),
    load('packages/effect-runtime/src/node/index.ts'),
    load('packages/usage-store/src/session-query-sqlite.ts'),
  ]);
  // The application starts this with its server. Without it `session.page` answers QueryFailed.
  registry.webReadObservabilityRuntimeRegistry.install(
    await observability.createWebReadObservabilityRuntime(
      sinks.makeSilentWideEventSinkLayer(
        runtime.makeAiUsageWideEventResource({
          instanceId: 'golden',
          nodeEnvironment: 'test',
          surface: 'web',
          testRuntime: true,
        }),
      ),
    ),
  );
  // The clock of the questions. Publication takes its instants as arguments.
  const RealDate = Date;
  globalThis.Date = new Proxy(RealDate, {
    construct: (target, inputs, newTarget) =>
      Reflect.construct(target, inputs.length === 0 ? [CLOCK] : inputs, newTarget),
    get: (target, property, receiver) => (property === 'now' ? () => CLOCK : Reflect.get(target, property, receiver)),
  });
  // The causes of the refusals go to the output of a server.
  console.error = () => undefined;

  const requestOf = (procedure, text, signal) =>
    new Request(`${ORIGIN}/rpc/session/${procedure === 'campaign-children' ? 'campaignChildren' : procedure}`, {
      body: `{"json":${text}}`,
      headers: { 'content-type': 'application/json', host: new URL(ORIGIN).host },
      method: 'POST',
      signal,
    });
  const answered = telling(async (procedure, question) => {
    const text = typeof question === 'string' ? question : JSON.stringify(question);
    const response = await handleWebRpcRequest(requestOf(procedure, text));
    const { json } = await response.json();
    const answer = response.ok ? json : { error: { code: json.code, message: json.message, data: json.data ?? null } };
    const canonical = canonicalJson(answer);
    const bytes = Buffer.byteLength(canonical);
    return {
      procedure,
      question: text,
      status: response.status,
      ...(bytes > MAXIMUM_WRITTEN_BYTES
        ? { digest: createHash('sha256').update(canonical).digest('hex'), bytes }
        : { answer }),
    };
  });

  /** What the application tells of a list whose reader leaves while the store is read. */
  const abandoned = async (question) => {
    const reader = new AbortController();
    const execute = ({ signal }) =>
      new Promise((_, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason));
        reader.abort();
      });
    const runRevisionQuery = (kind, request, signal) =>
      runRevisionQueryForServer(kind, request, { execute }, { signal });
    const handler = createWebRpcHttpHandler({
      createDependencies: () => Promise.resolve({ report: {}, session: { runRevisionQuery }, skills: {}, sync: {} }),
    });
    const text = JSON.stringify(question);
    toldEvents();
    await handler(requestOf('page', text, reader.signal)).catch(() => undefined);
    return { events: toldEvents().map(shortened), question: text };
  };

  const directory = await mkdtemp(path.join(tmpdir(), 'ai-usage-web-golden-'));
  process.env.HOME = directory;
  try {
    const MINUTE_MS = 60_000;
    const current = { expiresAt: CLOCK + 4 * MINUTE_MS, publishedAt: CLOCK - MINUTE_MS, revision: REVISION };
    const varied = makeSessions({ count: 60 });
    const few = makeSessions({ count: 9, seed: 7 });
    const paths = Object.fromEntries(
      ['varied', 'expired', 'empty'].map((name) => [name, path.join(directory, name, 'usage-store.sqlite')]),
    );
    await publish({ dbPath: paths.varied, sessions: varied, ...current });
    await publish({ dbPath: paths.empty, sessions: [], ...current });
    await publish({
      dbPath: paths.expired,
      expiresAt: CLOCK - 1,
      publishedAt: CLOCK - 20 * MINUTE_MS,
      revision: 'revision-expired',
      sessions: few.slice(0, 3),
    });
    await publish({
      dbPath: paths.expired,
      expiresAt: CLOCK + MINUTE_MS,
      publishedAt: CLOCK - 3 * MINUTE_MS,
      revision: 'revision-retained',
      sessions: few.slice(0, 6),
    });
    await publish({ dbPath: paths.expired, sessions: few, ...current });

    const rows = [];
    for (const [store, dbPath] of Object.entries(paths)) {
      const database = new Database(dbPath, { readonly: true });
      // Every table that holds something, as the publication left it.
      const tables = database
        .query("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
        .values()
        .flat();
      for (const table of tables) {
        const width = database.query(`SELECT * FROM ${table} LIMIT 0`).columnNames.length;
        const order = Array.from({ length: Math.min(3, width) }, (_, column) => column + 1).join(', ');
        const statement = database.query(`SELECT * FROM ${table} ORDER BY ${order}`);
        const values = statement.values();
        rows.push(...values.map((row) => ({ store, table, columns: statement.columnNames, row })));
      }
      database.close(true);
    }

    const exchanges = [];
    const ask = async (store, damage, dbPath, list) => {
      // It keeps lists by the name of their revision, which the damaged copies share.
      resetSessionQueryTotalsCacheForTests();
      process.env.AI_USAGE_DATABASE_PATH = dbPath;
      for (const [procedure, question] of list) {
        exchanges.push({ store, damage, ...(await answered(procedure, question)) });
      }
    };
    const knownOf = async (dbPath) => {
      const database = new Database(dbPath, { readonly: true });
      const one = (sql) => Object.values(database.query(sql).get() ?? { none: 'none' })[0];
      const here = `revision = '${REVISION}'`;
      const twin = database
        .query(
          `SELECT harness, machine_id AS machineId, json_extract(row_json, '$.source.harnessKey') AS harnessKey, json_extract(row_json, '$.source.sourceSessionId') AS id
           FROM served_report_rows WHERE ${here} GROUP BY 1, 2, 4 ORDER BY COUNT(*) DESC, MIN(ordinal) LIMIT 2`,
        )
        .all();
      const known = {
        alone: one(
          `SELECT campaign_key FROM served_report_rows WHERE ${here} AND COALESCE(campaign_total_count, 1) <= 1 ORDER BY ordinal`,
        ),
        aloneRow: one(
          `SELECT row_id FROM served_report_rows WHERE ${here} AND COALESCE(campaign_total_count, 1) <= 1 ORDER BY ordinal`,
        ),
        campaign: one(
          `SELECT campaign_key FROM served_report_rows WHERE ${here} AND campaign_root = 1 ORDER BY campaign_total_count DESC, ordinal`,
        ),
        damaged: one(`SELECT row_id FROM served_report_rows WHERE ${here} AND ordinal = 3`),
        damagedSource: database
          .query(
            `SELECT harness, machine_id AS machineId, json_extract(row_json, '$.source.sourceSessionId') AS sourceSessionId FROM served_report_rows WHERE ${here} AND ordinal = 3`,
          )
          .get(),
        first: one(`SELECT row_id FROM served_report_rows WHERE ${here} ORDER BY sort_date DESC, ordinal`),
        orphans: one(
          `SELECT campaign_key FROM served_report_rows WHERE ${here} GROUP BY campaign_key HAVING SUM(campaign_root) = 0 AND COUNT(*) > 1 ORDER BY MIN(ordinal)`,
        ),
        row: one(`SELECT row_id FROM served_report_rows WHERE ${here} AND ordinal = 10`),
        source: twin[1] ?? { harness: 'Codex', harnessKey: 'codex', id: 'none', machineId: 'machine-a' },
        twin: twin[0]?.id ?? 'none',
      };
      database.close(true);
      process.env.AI_USAGE_DATABASE_PATH = dbPath;
      const first = await answered('page', query());
      const cursor = JSON.parse(
        canonicalJson(
          (
            await handleWebRpcRequest(
              new Request(`${ORIGIN}/rpc/session/page`, {
                body: `{"json":${first.question}}`,
                headers: { 'content-type': 'application/json', host: new URL(ORIGIN).host },
                method: 'POST',
              }),
            ).then((response) => response.json())
          ).json,
        ),
      ).data?.nextCursor;
      return { ...known, cursor: cursor ?? 'sq1.0000000000000000.3' };
    };

    const known = await knownOf(paths.varied);
    const all = questionsOf(known);
    await ask('varied', null, paths.varied, all);
    const short = [
      ['page', query()],
      ['page', query({ revision: 'revision-retained' })],
      ['page', query({ revision: 'revision-expired' })],
      ['lookup', { revision: 'revision-retained', rowId: 'gone' }],
      ['lookup', { revision: 'revision-expired', rowId: 'gone' }],
      ['neighbors', { query: query({ revision: 'revision-expired' }), rowId: 'gone' }],
      ['campaign-children', { campaignKey: 'none', query: query({ revision: 'revision-retained' }) }],
    ];
    await ask('expired', null, paths.expired, short);
    await ask(
      'empty',
      null,
      paths.empty,
      short.slice(0, 2).concat([
        ['lookup', { revision: REVISION, rowId: 'gone' }],
        ['neighbors', { query: query(), rowId: 'gone' }],
        ['campaign-children', { campaignKey: 'none', query: query() }],
      ]),
    );
    const damages = [];
    for (const [index, [damage, statement]] of Object.entries(DAMAGES).entries()) {
      const to = path.join(directory, `damage-${index}`, 'usage-store.sqlite');
      await damaged({ from: paths.varied, row: 3, statement, to });
      damages.push({ name: damage, statement: statement.replaceAll(':row', '3') });
      await ask('varied', damage, to, [
        ['page', query({ pageSize: 200, sort: [{ desc: false, id: 'session' }] })],
        ['lookup', { revision: REVISION, rowId: known.damaged }],
        ['neighbors', { query: query(), rowId: known.damaged }],
        ['campaign-children', { campaignKey: known.campaign, query: query() }],
        ['campaign-children', { campaignKey: known.campaign, query: query({ pageSize: 1 }) }],
        ['lookup', { revision: REVISION, rowId: known.damaged, source: known.damagedSource }],
      ]);
    }
    // The data fits in an answer, and what stands around it does not. The Session is in no list of the other questions.
    for (const [index, [procedure, question]] of [
      ['page', query({ filters: filters({ fields: { campaign: known.alone } }), pageSize: 1 })],
      ['lookup', { revision: REVISION, rowId: known.aloneRow }],
    ].entries()) {
      const statementOf = (length) =>
        changedRow(
          `json_set(row_json, '$.source.sourcePath', replace(hex(zeroblob(${length})), '00', 'a'))`,
          `(SELECT ordinal FROM served_report_rows WHERE row_id = '${known.aloneRow}')`,
        );
      const storeOf = async (length) => {
        const to = path.join(directory, `large-${index}-${length}`, 'usage-store.sqlite');
        await damaged({ from: paths.varied, row: 3, statement: statementOf(length), to });
        return to;
      };
      resetSessionQueryTotalsCacheForTests();
      process.env.AI_USAGE_DATABASE_PATH = await storeOf(1);
      const response = await handleWebRpcRequest(requestOf(procedure, JSON.stringify(question)));
      const { json } = await response.json();
      const length = MAX_SESSION_QUERY_RESULT_BYTES - Buffer.byteLength(JSON.stringify(json.data)) + 1;
      const damage = `an answer of ${procedure} that is too large with what stands around its data`;
      damages.push({ name: damage, statement: statementOf(length) });
      await ask('varied', damage, await storeOf(length), [[procedure, question]]);
    }
    await Bun.write(
      path.join(import.meta.dir, 'sessions.json'),
      `{\n"clock": ${CLOCK},\n"rows": ${lines(rows)},\n"damages": ${lines(damages)},\n"abandoned": ${JSON.stringify(await abandoned(query()))},\n"exchanges": ${lines(exchanges)}\n}\n`,
    );
    console.log(`${rows.length} rows, ${exchanges.length} exchanges, ${damages.length} damages`);
  } finally {
    await rm(directory, { force: true, recursive: true });
  }
};

if (import.meta.main) {
  await main();
}
