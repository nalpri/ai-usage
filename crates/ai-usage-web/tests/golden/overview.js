/**
 * Writes `overview.json`, one item per line, from the TypeScript application:
 * `TZ=America/New_York bun crates/ai-usage-web/tests/golden/overview.js`.
 *
 * It publishes the stores of `sessions.js` again, whose rows are in `sessions.json`, changes what some of them hold and
 * asks for their overview. The answers are written as the Rust server sends them: without the envelope of oRPC.
 */

import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { CLOCK, DAMAGES, damaged, makeSessions, publish } from './sessions.js';
import { throwUnlessInNewYork } from './zone.js';

throwUnlessInNewYork();
const root = path.resolve(import.meta.dir, '../../../..');
const load = (file) => import(path.join(root, file));
const ORIGIN = 'http://127.0.0.1:3000';
const MINUTE = 60_000;
/** An answer this large is told by its digest. */
const MAXIMUM_WRITTEN_BYTES = 9000;

const FULL = { includeAdvanced: true, includeCounterCoverage: true };
const BRIEF = { includeAdvanced: false };
const FORMS = [FULL, { includeAdvanced: true }, BRIEF, { includeAdvanced: false, includeCounterCoverage: true }];
const DIMENSIONS = ['campaign', 'harness', 'machine', 'model', 'origin', 'project', 'provider'];
const GRANULARITIES = ['day', 'week', 'month'];
const RANGES = [
  // Whole days of New York, then one side of them, then a bound inside a day.
  { from: '2026-06-20T04:00:00.000Z', to: '2026-07-01T03:59:59.999Z' },
  { from: '2026-07-01T04:00:00.000Z', to: null },
  { from: null, to: '2026-06-10T03:59:59.999Z' },
  { from: '2026-06-20T13:30:00.500Z', to: null },
  { from: '2026-08-01T04:00:00.000Z', to: null },
  { from: '0001-01-01T00:00:00.000Z', to: '9999-12-31T23:59:59.999Z' },
  // A year that no calendar of the server has: not of whole days, and of whole days.
  { from: '+030000-01-01T05:00:00.000Z', to: '+030000-02-01T00:01:00.000Z' },
  { from: '+030000-01-01T05:00:00.000Z', to: '+030000-02-01T04:59:59.999Z' },
  { from: '+030000-01-01T05:00:00.000Z', to: null },
];
const FILTERS = [
  { harness: ['Codex'] },
  { harness: ['nothing'] },
  { machine: ['machine-b', ' machine-c '] },
  { origin: ['classifier'] },
  { query: ' Refactor ' },
  { fields: { model: ['gpt-5.4-mini', 'kimi-k2'] } },
  { fields: { project: 'zeta', provider: 'Anthropic' } },
  { localTimeCell: { hour: 20, weekday: 2 } },
];

const question = (form, { filters, range, revision, ...timeline } = {}) => ({
  ...form,
  query: {
    filters: { fields: {}, harness: [], machine: [], query: '', ...filters },
    range: range ?? { from: null, to: null },
    revision: revision ?? 'revision-current',
  },
  timeline: { dimension: 'harness', granularity: 'week', ...timeline },
});
const everywhere = (change) => FORMS.map((form) => question(form, change));
const both = (change) => [question(FULL, change), question(BRIEF, change)];

const QUESTIONS = [
  ...DIMENSIONS.flatMap((dimension, index) =>
    everywhere({ dimension, granularity: GRANULARITIES[index % GRANULARITIES.length] }),
  ),
  ...RANGES.flatMap((range, index) =>
    everywhere({ dimension: DIMENSIONS[index % DIMENSIONS.length], granularity: 'day', range }),
  ),
  ...FILTERS.flatMap((filters) => both({ dimension: 'model', filters, range: RANGES[0] })),
];
const valid = question(FULL);
const INVALID = [
  { ...valid, includeAdvanced: 1 },
  { ...valid, includeCounterCoverage: false },
  { ...valid, includeCounterCoverage: null },
  { ...valid, timeline: { dimension: 'harness' } },
  { ...valid, timeline: { dimension: 'year', granularity: 'year', more: 1 } },
  { ...valid, query: { ...valid.query, range: { from: '2026-06-20T04:00:00.000Z', to: '2026-06-01T04:00:00.000Z' } } },
  { extra: 1 },
];

const row = (change) => `UPDATE served_report_rows SET row_json = ${change} WHERE ordinal = 3`;
const member = (name, value) => row(`json_set(row_json, '$.${name}', ${value})`);
const everyTime = (time) =>
  `UPDATE served_report_rows SET active_time = ${time}, row_json = json_set(row_json, '$.activeTime', ${time}) WHERE active_time IS NOT NULL`;
/** The hours of New York from November 2025 to March 2026 and just around, as a publication writes them. */
const LOCAL_TIMES = `UPDATE served_report_rows SET
  local_time_hour = (active_time / 3600000 + local.hours) % 24,
  local_time_weekday = ((active_time / 3600000 + local.hours) / 24 + 3) % 7
  FROM (
    SELECT ordinal AS at, CASE
      WHEN active_time < unixepoch('2025-11-02T06:00:00Z') * 1000 THEN -4
      WHEN active_time < unixepoch('2026-03-08T07:00:00Z') * 1000 THEN -5
      ELSE -4 END AS hours
    FROM served_report_rows
  ) AS local
  WHERE local.at = ordinal AND active_time IS NOT NULL`;
/** What a store is changed into before it is asked, each a statement of SQLite. */
const CHANGES = {
  ...Object.fromEntries(Object.entries(DAMAGES).map(([name, statement]) => [name, statement.replaceAll(':row', '3')])),
  // Members that the overview reads past, and some that it does not.
  'a label that is a number': member('sessionLabel', '7'),
  'a project that is a number': member('project', '7'),
  'an unknown cause of no origin': row(
    "json_set(json_remove(row_json, '$.origin'), '$.originProvenance', 'origin-lost')",
  ),
  'an origin that is none': member('origin', "'robot'"),
  'a path that is a number': member('source.sourcePath', '7'),
  'a source without a machine': row(`json_remove(row_json, '$.source.machineId')`),
  'a date that is another': member('activeDate', "'2026-06-01T00:00:00.000Z'"),
  'a harness with blanks around it':
    "UPDATE served_report_rows SET harness = ' Codex', row_json = json_set(row_json, '$.harness', ' Codex') WHERE ordinal = 3",
  'a harness that every object has':
    "UPDATE served_report_rows SET harness = 'constructor', row_json = json_set(row_json, '$.harness', 'constructor') WHERE ordinal = 3",
  'a time that is no whole number':
    "UPDATE served_report_rows SET active_time = active_time + 0.5, row_json = json_set(row_json, '$.activeTime', active_time + 0.5) WHERE active_time IS NOT NULL",
  'automated reviews of nobody':
    "UPDATE served_report_rows SET origin = 'classifier', row_json = json_set(row_json, '$.origin', 'classifier', '$.source.rootSourceSessionId', 'gone', '$.source.sourceSessionId', 'orphan-' || ordinal) WHERE ordinal = 3",
  'costs that add up in one order only':
    "UPDATE served_report_rows SET cost_approx = 0.1 * ordinal, row_json = json_set(json_remove(row_json, '$.modelSegments', '$.origin'), '$.costApprox', 0.1 * ordinal), origin = NULL WHERE ordinal % 2 = 0",
  'a zone in the south':
    "UPDATE served_report_support SET support_json = json_set(support_json, '$.timeZone', 'Pacific/Apia')",
  'a report of another time':
    "UPDATE served_report_support SET support_json = json_set(support_json, '$.generatedAt', '2026-06-25T00:00:00.000Z')",
  'Sessions on the Sundays when the clocks change': `${everyTime(
    "CASE ordinal % 2 WHEN 0 THEN unixepoch('2025-11-02T03:00:00Z') ELSE unixepoch('2026-03-08T04:00:00Z') END * 1000 + ordinal * 1800000",
  )}; ${LOCAL_TIMES}`,
  'more days than an answer can hold': everyTime(
    "unixepoch('1900-01-01T12:00:00Z') * 1000 + ordinal * 2 * 365 * 86400000",
  ),
  'the last days of the calendar': everyTime("unixepoch('9999-12-27T12:00:00Z') * 1000 - ordinal * 86400000"),
  'members of a campaign without a date':
    "UPDATE served_report_rows SET row_json = json_remove(row_json, '$.activeDate', '$.date', '$.endDate') WHERE campaign_root = 0",
  'automated reviews that cost too much together':
    "UPDATE served_report_rows SET cost_actual = 1e308, row_json = json_set(row_json, '$.costActual', 1e308) WHERE campaign_key IN (SELECT campaign_key FROM served_report_rows WHERE origin = 'classifier') AND (origin = 'classifier' OR ordinal = (SELECT min(ordinal) FROM served_report_rows WHERE campaign_root = 1 AND campaign_key IN (SELECT campaign_key FROM served_report_rows WHERE origin = 'classifier')))",
  'automated reviews that cost too much of a subscription together':
    "UPDATE served_report_rows SET cost_quota = 1e308, row_json = json_set(row_json, '$.costQuota', 1e308) WHERE campaign_key IN (SELECT campaign_key FROM served_report_rows WHERE origin = 'classifier') AND (origin = 'classifier' OR ordinal = (SELECT min(ordinal) FROM served_report_rows WHERE campaign_root = 1 AND campaign_key IN (SELECT campaign_key FROM served_report_rows WHERE origin = 'classifier')))",
  'more Sessions without counters than Sessions':
    "UPDATE served_report_rows SET usage_unavailable = 1, active_time = unixepoch('2026-06-20T12:00:00Z') * 1000, row_json = json_set(row_json, '$.usageUnavailable', json('true'), '$.activeTime', unixepoch('2026-06-20T12:00:00Z') * 1000); UPDATE served_session_model_segments SET model_key = model_key || ordinal, ordinal = 1 WHERE ordinal > 20",
};

/** The sums of its Sessions that pass are finite. Only the row of the campaign counts its automated reviews too. */
const OF_REVIEWED = [{}, { fields: { campaign: 'machine-a:opencode:opencode-root-8' } }].flatMap((filters) =>
  both({ filters: { ...filters, origin: ['human', 'subagent'] } }),
);
/** The other questions about some of these stores. */
const ASKED_OF = {
  'more Sessions without counters than Sessions': [question(FORMS[3])],
  'Sessions on the Sundays when the clocks change': [
    ...GRANULARITIES.flatMap((granularity) => both({ dimension: 'project', granularity })),
    ...both({ granularity: 'day', range: { from: '2025-11-02T04:00:00.000Z', to: '2025-11-03T04:59:59.999Z' } }),
    ...both({ granularity: 'day', range: { from: '2026-03-08T05:00:00.000Z', to: '2026-03-09T03:59:59.999Z' } }),
    ...[0, 1, 2, 3].flatMap((hour) => both({ filters: { localTimeCell: { hour, weekday: 6 } } })),
  ],
  'automated reviews that cost too much together': OF_REVIEWED,
  'automated reviews that cost too much of a subscription together': OF_REVIEWED,
  'more days than an answer can hold': GRANULARITIES.flatMap((granularity) => both({ granularity })),
  'the last days of the calendar': GRANULARITIES.flatMap((granularity) => both({ granularity })),
};

const lines = (items) => `[\n${items.map((item) => JSON.stringify(item)).join(',\n')}\n]`;

const [{ handleWebRpcRequest }, { canonicalJson }] = await Promise.all([
  load('apps/web/src/lib/server/rpc/handler.server.ts'),
  load('packages/report-core/src/delegation-request.ts'),
]);
// The clock of the questions. Publication takes its instants as arguments.
const RealDate = Date;
globalThis.Date = new Proxy(RealDate, {
  construct: (target, inputs, newTarget) =>
    Reflect.construct(target, inputs.length === 0 ? [CLOCK] : inputs, newTarget),
  get: (target, property, receiver) => (property === 'now' ? () => CLOCK : Reflect.get(target, property, receiver)),
});
// The causes of the refusals go to the output of a server.
console.error = () => undefined;

const answered = async (dbPath, asked) => {
  process.env.AI_USAGE_DATABASE_PATH = dbPath;
  const body = JSON.stringify(asked);
  const response = await handleWebRpcRequest(
    new Request(`${ORIGIN}/rpc/report/focusedOverview`, {
      body: `{"json":${body}}`,
      headers: { 'content-type': 'application/json', host: new URL(ORIGIN).host },
      method: 'POST',
    }),
  );
  const { json: value } = await response.json();
  const answer = response.ok
    ? value
    : { error: { code: value.code, message: value.message, data: value.data ?? null } };
  const canonical = canonicalJson(answer);
  return {
    question: body,
    status: response.status,
    ...(Buffer.byteLength(canonical) > MAXIMUM_WRITTEN_BYTES
      ? { digest: createHash('sha256').update(canonical).digest('hex') }
      : { answer }),
  };
};

const directory = await mkdtemp(path.join(tmpdir(), 'ai-usage-web-golden-'));
process.env.HOME = directory;
try {
  const paths = Object.fromEntries(
    ['varied', 'empty'].map((name) => [name, path.join(directory, name, 'usage-store.sqlite')]),
  );
  const current = { expiresAt: CLOCK + 4 * MINUTE, publishedAt: CLOCK - MINUTE, revision: 'revision-current' };
  await publish({ dbPath: paths.varied, sessions: makeSessions({ count: 60 }), ...current });
  await publish({ dbPath: paths.empty, sessions: [], ...current });
  const exchanges = [];
  const ask = async (store, change, dbPath, questions) => {
    for (const asked of questions) {
      exchanges.push({ store, change, ...(await answered(dbPath, asked)) });
    }
  };
  await ask('varied', null, paths.varied, [...QUESTIONS, ...INVALID, ...both({ revision: 'revision-gone' })]);
  await ask('empty', null, paths.empty, both({ range: RANGES[0] }));
  for (const [index, [change, statement]] of Object.entries(CHANGES).entries()) {
    const to = path.join(directory, `change-${index}`, 'usage-store.sqlite');
    // The application keeps the lists that it read last, by the name and the digest of their revision.
    const digest = createHash('sha256').update(change).digest('hex');
    await damaged({
      from: paths.varied,
      row: 3,
      statement: `UPDATE served_report_revisions SET capture_fingerprint = '${digest}'; ${statement}`,
      to,
    });
    await ask('varied', change, to, [
      ...both({ dimension: 'harness' }),
      ...both({ dimension: 'origin', range: RANGES[1] }),
      ...(ASKED_OF[change] ?? []),
    ]);
  }
  const changes = lines(Object.entries(CHANGES).map(([name, statement]) => ({ name, statement })));
  await Bun.write(
    path.join(import.meta.dir, 'overview.json'),
    `{\n"changes": ${changes},\n"exchanges": ${lines(exchanges)}\n}\n`,
  );
  const failed = exchanges.filter(({ answer }) => answer?.ok === false).length;
  const refused = exchanges.filter(({ status }) => status !== 200).length;
  console.log(`${exchanges.length} exchanges, ${failed} without data, ${refused} refused`);
} finally {
  await rm(directory, { force: true, recursive: true });
}
