/**
 * Writes `breakdown.json`, one item per line, from the TypeScript application:
 * `TZ=America/New_York bun crates/ai-usage-web/tests/golden/breakdown.js`.
 */
import { answersOf, DAMAGES_OF_ROW, member, numbers } from './revision.js';

const DAMAGES = [
  'a row that is no JSON',
  'segments of no row',
  'a count of rows that is wrong',
  'a projection of an older version',
  'no support',
];

const DIMENSIONS = ['campaign', 'harness', 'machine', 'model', 'origin', 'provider', 'project'];
const FLOW = { includeObservatory: true };

const question = ({ filters, range, revision, ...form } = {}) => ({
  ...form,
  query: {
    filters: { fields: {}, harness: [], machine: [], query: '', ...filters },
    range: range ?? { from: null, to: null },
    revision: revision ?? 'revision-current',
  },
});
const valuesOf = (partition, change) => question({ partition, ...change });
const searched = (partitionText, partition = []) => valuesOf(partition, { partitionText });

const RANGES = [
  { from: '2026-06-20T04:00:00.000Z', to: '2026-07-01T03:59:59.999Z' },
  { from: '2026-08-01T04:00:00.000Z', to: null },
];
const MODELS = { fields: { model: ['gpt-5.4-mini', 'kimi-k2'] } };
const FILTERS = [
  { harness: ['Codex'] },
  { machine: ['machine-b', ' machine-c '] },
  { origin: ['classifier'] },
  { query: ' Refactor ' },
  MODELS,
  { fields: { project: 'zeta', provider: 'Anthropic' } },
  { localTimeCell: { hour: 20, weekday: 2 } },
];
/** Each is the first of two, and each the second of two. */
const PAIRS = DIMENSIONS.flatMap((first, place) =>
  [1, 3].map((further) => [first, DIMENSIONS[(place + further) % DIMENSIONS.length]]),
);
const TEXTS = [
  'code',
  'CODE',
  'machine',
  // A part of the name of a dimension, which finds all its values.
  'mod',
  'zeta',
  'nothing like this',
  ' ',
  '%',
  // Texts that SQLite does not know the capitals of.
  'É',
  'é',
  'Σ',
  '\u212a',
  '\t',
];

const valid = question({ ...FLOW, partition: ['harness', 'model'], partitionText: 'text' });
const INVALID = [
  { ...valid, includeObservatory: false },
  { ...valid, includeObservatory: null },
  { ...valid, partition: 'harness' },
  { ...valid, partition: ['harness', 'harness'] },
  { ...valid, partition: ['harness', 'year'] },
  { ...valid, partition: ['harness', 'model', 'origin'] },
  { ...valid, partition: ['harness', 'model', 'harness'] },
  { ...valid, partitionText: 'x'.repeat(513) },
  { ...valid, partitionText: 7 },
  { ...valid, query: { ...valid.query, range: { from: '2026-06-20T04:00:00.000Z', to: '2026-06-01T04:00:00.000Z' } } },
  { extra: 1 },
];

/** Gives one Session so many models more. */
const manyModels = (count, name) => `${numbers(count)}
    INSERT INTO served_session_model_filter_keys SELECT revision, 3, ${name} FROM numbers, served_report_revisions;
    UPDATE served_report_revisions SET filter_key_count = (SELECT COUNT(*) FROM served_session_model_filter_keys)`;
/** With the models that the store has, as many as a request may read. */
const MODELS_TO_READ = 51_015;
/**
 * SQLite does not know the capital of their letter, so the models are read one by one until there are 201 with it. They
 * are the first or the last ones.
 */
const FOUND = 201;
const FOUND_FIRST = `CASE WHEN number <= ${FOUND} THEN 'a É ' ELSE 'model ' END || number`;
const foundLast = (count) => `CASE WHEN number > ${count - FOUND} THEN 'z É ' ELSE 'model ' END || number`;
/** Makes every Session that is not a root one that has no counters. */
const forks = (harness, change) => `UPDATE served_report_rows SET usage_unavailable = 0 WHERE campaign_root = 1;
    UPDATE served_report_rows SET project_key = CASE ordinal % 3 WHEN 0 THEN 'p' ELSE COALESCE(campaign_key, 'q') END;
    UPDATE served_report_rows SET usage_unavailable = 1, cost_known = 1, unpriced_fresh_tokens = 0,
      source_row_json = json_set(${change}, '$.source.harnessKey', '${harness}', '$.source.parentSourceSessionId', 'root')
      WHERE campaign_root = 0`;
const WITHOUT_SEGMENTS = "json_remove(source_row_json, '$.modelSegments')";
const support = (change) => `UPDATE served_report_support SET support_json = ${change}`;
const configured = (group) =>
  support(`json_set(support_json, '$.projectGroupConfigs', json('[${JSON.stringify(group)}]'))`);
const ofColumns = (change) => `UPDATE served_report_rows SET ${change} WHERE ordinal = 3`;
const GROUP = { id: 'one', name: 'One', sources: [{ project: 'alpha' }] };

/** What a store is changed into before it is asked, each a statement of SQLite. */
const CHANGES = {
  ...Object.fromEntries(DAMAGES.map((name) => [name, DAMAGES_OF_ROW[name]])),
  'a Session that is a part': member('partial', "json('true')"),
  'values without a name': `UPDATE served_report_rows SET machine_id = '', machine_label = '' WHERE ordinal % 3 = 0;
    UPDATE served_report_rows SET project_key = '', project_label = '' WHERE ordinal % 4 = 0;
    UPDATE served_report_rows SET provider_display = '' WHERE ordinal % 5 = 0;
    UPDATE served_report_rows SET machine_label = '' WHERE ordinal % 7 = 0`,
  'costs that add up in one order only':
    'UPDATE served_report_rows SET cost_approx = 0.1 * ordinal; UPDATE served_session_model_segments SET cost_approx = 0.1 * ordinal',
  'groups of the same cost': `UPDATE served_report_rows SET cost_approx = 0, cost_known = 1, unpriced_fresh_tokens = 0,
      provider_display = CASE ordinal % 4 WHEN 0 THEN '\u{1f680}' WHEN 1 THEN '\uff5e' WHEN 2 THEN 'z' ELSE 'É' END,
      project_key = CASE ordinal % 4 WHEN 0 THEN '\u{1f680}' WHEN 1 THEN '\uff5e' WHEN 2 THEN 'z' ELSE 'É' END`,
  'forks that count as a part of their root': forks('codex', WITHOUT_SEGMENTS),
  'forks of a harness that copies nothing': forks('opencode', WITHOUT_SEGMENTS),
  'forks that tell their models apart': forks('codex', "json_set(source_row_json, '$.modelSegments', json('[]'))"),
  'projects with several labels':
    "UPDATE served_report_rows SET project_label = 'label ' || (ordinal * 7 % 11), project_key = 'p' || (ordinal % 2)",
  'more projects and models than are shown': `UPDATE served_report_rows SET project_key = 'p' || ordinal, project_label = 'P' || ordinal;
    UPDATE served_session_model_segments SET model_key = CASE ordinal % 9 WHEN 0 THEN 'null' WHEN 1 THEN 'É' ELSE 'm' || ordinal END || substr('ab', segment_position, 1)`,
  'as many tokens for every project and model': `UPDATE served_report_rows SET project_key = CASE ordinal % 5 WHEN 0 THEN 'é' ELSE 'e' END || ordinal;
    UPDATE served_session_model_segments SET tok_in = 1, tok_out = 0, tok_cr = 0, tok_cw = 0,
      model_key = CASE ordinal % 5 WHEN 0 THEN 'é' ELSE 'e' END || ordinal || model_key`,
  'more models than a list has': manyModels(
    300,
    "'model ' || number || CASE number % 100 WHEN 0 THEN ' É' ELSE '' END",
  ),
  'as many models as a request may read': manyModels(MODELS_TO_READ, foundLast(MODELS_TO_READ)),
  'one model more than a request may read': manyModels(MODELS_TO_READ + 1, foundLast(MODELS_TO_READ + 1)),
  'more models than a request may read, and enough of them first': manyModels(MODELS_TO_READ + FOUND, FOUND_FIRST),
  'costs that are too much together': 'UPDATE served_report_rows SET cost_approx = 1e308',
  'models that cost too much together': 'UPDATE served_session_model_segments SET cost_approx = 1e308',
  'more tokens than a number holds': 'UPDATE served_session_model_segments SET tok_in = 9007199254740991',
  'tokens that are no whole number': 'UPDATE served_session_model_segments SET tok_in = 1.5 WHERE ordinal = 3',
  'tokens without a price of one Session with a price':
    'UPDATE served_report_rows SET cost_known = 1, unpriced_fresh_tokens = 5 WHERE ordinal = 3',
  'tokens without a price where every Session has one':
    'UPDATE served_report_rows SET cost_known = 1, unpriced_fresh_tokens = 5',
  'fewer tokens without a price than none where every Session has one':
    'UPDATE served_report_rows SET cost_known = 1, unpriced_fresh_tokens = -1',
  'fewer tokens without a price than none in a project with a price': ofColumns(
    "project_key = 'own', cost_known = 1, unpriced_fresh_tokens = -1",
  ),
  'fewer tokens without a price than none in a project without one': ofColumns(
    "project_key = 'own', cost_known = 0, tok_in = 1, unpriced_fresh_tokens = -1",
  ),
  'lines without a number':
    'UPDATE served_report_rows SET lines_measured = 1, lines_added = NULL, lines_deleted = NULL',
  'a name that is as long as it may be':
    "UPDATE served_report_rows SET project_label = replace(hex(zeroblob(1024)), '00', 'ab')",
  'a name that is too long':
    "UPDATE served_report_rows SET project_label = replace(hex(zeroblob(1024)), '00', 'ab') || 'c'",
  'a cost that is a text': ofColumns("cost_approx = 'bad'"),
  'a cost that is a text with a number': ofColumns("cost_approx = cost_approx || ' or so'"),
  'tokens that are a text': ofColumns("tok_in = 'bad', fresh_tokens = 'bad', tok_cr = '7 or so'"),
  'lines that are a text': ofColumns("lines_added = 'bad', lines_measured = 1"),
  'a label that is bytes': ofColumns("project_label = x'ff41', machine_label = x'ff41'"),
  'a key that is bytes': ofColumns("project_key = x'41', provider_display = x'41'"),
  'a text that is no UTF-8': ofColumns("project_label = CAST(x'ff41' AS TEXT), harness = CAST(x'ff42' AS TEXT)"),
  'a cost of a model that is a text': "UPDATE served_session_model_segments SET cost_approx = 'bad' WHERE ordinal = 3",
  'tokens of a model that are a text': "UPDATE served_session_model_segments SET tok_in = 'bad' WHERE ordinal = 3",
  'fewer tokens than none': ofColumns('fresh_tokens = -1e9'),
  'a warning that is longer than an answer': support(
    "json_set(support_json, '$.warnings', json_array(json_object('message', printf('%.13000000c', 'a'))))",
  ),
  'a support that is no support': support(`'{}'`),
  'a group that was configured': configured(GROUP),
  'a group of another version': configured({ ...GROUP, more: 1 }),
  'a source of another version': configured({ ...GROUP, sources: [{ more: 1, project: 'alpha' }] }),
};

/** The other questions about some of these stores. */
const OF_SOME = {
  // The harnesses are read before the models of each, so there are too many of both together.
  'as many models as a request may read': [searched('é', ['model']), searched('é', ['harness', 'model'])],
  'more models than a list has': [
    valuesOf(['model']),
    valuesOf(['harness', 'model']),
    ...['model 2', 'é', 'É', '\u212a'].map((text) => searched(text, ['model'])),
  ],
  'one model more than a request may read': [searched('é', ['model'])],
  'more models than a request may read, and enough of them first': [searched('é', ['model'])],
  'projects with several labels': [searched('label 1', ['project']), searched('p1', ['project'])],
  'values without a name': [...PAIRS.map((pair) => valuesOf(pair)), searched('recorded'), searched('unknown')],
};

await answersOf({
  changes: CHANGES,
  file: 'breakdown.json',
  ofChanged: [question(), question({ ...FLOW, partition: [] }), valuesOf([])],
  ofEmpty: [question(), question(FLOW), valuesOf([]), valuesOf(['harness', 'model'])],
  ofSome: OF_SOME,
  ofVaried: [
    question(),
    question(FLOW),
    ...FILTERS.flatMap((filters) => [question({ filters }), question({ ...FLOW, filters }), valuesOf([], { filters })]),
    ...RANGES.flatMap((range) => [question({ range }), question({ ...FLOW, partition: ['model'], range })]),
    ...[[], ...DIMENSIONS.map((dimension) => [dimension]), ...PAIRS].map((partition) => valuesOf(partition)),
    valuesOf(['harness', 'model'], { filters: MODELS }),
    valuesOf(['model', 'harness'], { filters: MODELS }),
    ...TEXTS.map((text) => searched(text)),
    searched('CODE', ['model', 'project']),
    // A text without values to look for only names the question.
    question({ partitionText: 'zeta' }),
    question({ partition: [], partitionText: '' }),
    ...INVALID,
    question({ revision: 'revision-gone' }),
    valuesOf([], { revision: 'revision-gone' }),
  ],
  operation: '/report/focusedBreakdown',
});
