/**
 * Writes `overview.json`, one item per line, from the TypeScript application:
 * `TZ=America/New_York bun crates/ai-usage-web/tests/golden/overview.js`.
 */
import { answersOf, DAMAGES_OF_ROW, member, row } from './revision.js';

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
  ...RANGES.flatMap((range, index) => everywhere({ dimension: DIMENSIONS[index], granularity: 'day', range })),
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
};

await answersOf({
  changes: CHANGES,
  file: 'overview.json',
  ofChanged: [...both({ dimension: 'harness' }), ...both({ dimension: 'origin', range: RANGES[1] })],
  ofEmpty: both({ range: RANGES[0] }),
  ofVaried: [...QUESTIONS, ...INVALID, ...both({ revision: 'revision-gone' })],
  operation: '/report/focusedOverview',
});
