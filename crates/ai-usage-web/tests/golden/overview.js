/**
 * Writes `overview.json`, one item per line, from the TypeScript application:
 * `TZ=America/New_York bun crates/ai-usage-web/tests/golden/overview.js`.
 */
import { answersOf, DAMAGES_OF_ROW, everyTime, member, numbers, row } from './revision.js';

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
/** Gives one Session so many models more. Each of them is a row that an Overview reads. */
const manyModels = (count) => `${numbers(count)}
    INSERT INTO served_session_model_segments
      SELECT revision, 3, 'model ' || number, 1000 + number, 0, 1, 0, 0, 0, 1, 0 FROM numbers, served_report_revisions;
    UPDATE served_report_revisions SET segment_count = (SELECT COUNT(*) FROM served_session_model_segments)`;
/** How many models more an Overview without its advanced part may read, beside the campaigns that cost the most. */
const MODELS_TO_READ = 50_882;
/** One Session costs the most and is the longest, and is in no campaign. Its row is read once. */
const ALONE =
  'UPDATE served_report_rows SET campaign_key = NULL, cost_approx = 1e6, duration_ms = 1e12 WHERE ordinal = 3';
const MODELS_TO_READ_ALONE = 50_892;
/** What a store is changed into before it is asked, each a statement of SQLite. */
const CHANGES = {
  ...DAMAGES_OF_ROW,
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
  'as many models as an Overview may read': manyModels(MODELS_TO_READ),
  'one model more than an Overview may read': manyModels(MODELS_TO_READ + 1),
  'a Session in no campaign, and as many models as an Overview may read': `${ALONE}; ${manyModels(MODELS_TO_READ_ALONE)}`,
  'a Session in no campaign, and one model more than an Overview may read': `${ALONE}; ${manyModels(MODELS_TO_READ_ALONE + 1)}`,
  'more Sessions without counters than Sessions':
    "UPDATE served_report_rows SET usage_unavailable = 1, active_time = unixepoch('2026-06-20T12:00:00Z') * 1000, row_json = json_set(row_json, '$.usageUnavailable', json('true'), '$.activeTime', unixepoch('2026-06-20T12:00:00Z') * 1000); UPDATE served_session_model_segments SET model_key = model_key || ordinal, ordinal = 1 WHERE ordinal > 20",
};

/** The sums of its Sessions that pass are finite. Only the row of the campaign counts its automated reviews too. */
const OF_REVIEWED = [{}, { fields: { campaign: 'machine-a:opencode:opencode-root-8' } }].flatMap((filters) =>
  both({ filters: { ...filters, origin: ['human', 'subagent'] } }),
);
/** The application counts fewer rows for a campaign that it has just read, so nothing else asks for this period. */
const OF_MANY_MODELS = [question(BRIEF, { range: { from: null, to: '2026-08-01T03:59:59.999Z' } })];
/** The other questions about some of these stores. */
const OF_SOME = {
  'as many models as an Overview may read': OF_MANY_MODELS,
  'one model more than an Overview may read': OF_MANY_MODELS,
  'a Session in no campaign, and as many models as an Overview may read': OF_MANY_MODELS,
  'a Session in no campaign, and one model more than an Overview may read': OF_MANY_MODELS,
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

await answersOf({
  changes: CHANGES,
  file: 'overview.json',
  ofChanged: [...both({ dimension: 'harness' }), ...both({ dimension: 'origin', range: RANGES[1] })],
  ofSome: OF_SOME,
  ofEmpty: both({ range: RANGES[0] }),
  ofVaried: [...QUESTIONS, ...INVALID, ...both({ revision: 'revision-gone' })],
  operation: '/report/focusedOverview',
});
