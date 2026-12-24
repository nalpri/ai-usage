/**
 * Writes `activity.json`, one item per line, from the TypeScript application:
 * `TZ=America/New_York bun crates/ai-usage-web/tests/golden/activity.js`.
 */
import { answersOf, DAMAGES_OF_ROW, everyTime } from './revision.js';

const selection = (change) => ({ harness: [], machine: [], origin: [], range: 'all', ...change });

const PERIODS = [
  'today',
  '7d',
  '30d',
  '90d',
  'all',
  'custom',
  '..',
  '2026-06-20..2026-06-20',
  '2026-06-20..2026-06-30',
  '2026-07-01..',
  '..2026-06-10',
  // It begins after today, ends before it begins, and is longer than an answer.
  '2027-01-01..',
  '2026-06-20..2026-06-10',
  '2020-01-01..2026-06-30',
  // The first and the last day that can be asked for, and two on which the clocks change.
  '0000-01-01..0000-01-01',
  '9999-12-31..9999-12-31',
  '2026-03-08..2026-03-08',
  '2026-11-01..2026-11-01',
];
const FILTERS = [
  { harness: [' Codex ', 'Codex'] },
  { harness: ['nothing'], range: 'today' },
  { machine: ['machine-b'], range: '30d' },
  { origin: ['classifier', 'subagent'] },
  { query: ' Refactor ' },
  { fields: { model: ['gpt-5.4-mini', 'kimi-k2'] } },
  { fields: { project: 'zeta', provider: 'Anthropic' } },
  { localTimeCell: { hour: 20, weekday: 2 } },
  { revision: 'revision-current' },
  { revision: 'revision-gone' },
];
const INVALID = [
  { range: '1d' },
  { range: '2026-02-30..' },
  { range: 7 },
  { origin: [' human '] },
  { origin: ['human', 'human', 'human', 'human'] },
  { revision: '' },
  { fields: { campaign: '' }, localTimeCell: { hour: 24 }, more: 1, query: null },
].map(selection);

await answersOf({
  changes: {
    ...DAMAGES_OF_ROW,
    'a time after every day': everyTime('8640000000000000 + ordinal'),
    'a time that is no whole number': everyTime('active_time + 0.5'),
    'the last minutes before the report': everyTime("unixepoch('2026-07-15T11:59:00Z') * 1000 - ordinal * 15000"),
    'the minutes after the report': everyTime("unixepoch('2026-07-15T11:59:00Z') * 1000 + ordinal * 60000"),
    // Up to the day after the next one.
    'the hours after the report': everyTime("unixepoch('2026-07-15T11:59:00Z') * 1000 + ordinal * 2400000"),
    // Such a time is the one of the number it begins with. The last of its hour is then no number.
    'a time that is a text': "UPDATE served_report_rows SET active_time = 'bad' WHERE ordinal = 3",
    'a time that is a text with a number':
      "UPDATE served_report_rows SET active_time = active_time || ' or so' WHERE ordinal = 3",
    'a time without an end': 'UPDATE served_report_rows SET active_time = 9e999 WHERE ordinal = 3',
    'a report that was made in another year':
      "UPDATE served_report_revisions SET generated_at = '2025-01-01T03:00:00.000Z'",
  },
  file: 'activity.json',
  ofChanged: [selection({ range: 'all' }), selection({ range: 'today' }), selection({ range: '2026-06-01..' })],
  ofSome: { 'the hours after the report': ['7d', '30d', '90d'].map((range) => selection({ range })) },
  ofEmpty: [selection({ range: 'all' }), selection({ range: '7d' }), selection({ range: '2026-06-01..2026-06-30' })],
  ofVaried: [...PERIODS.map((range) => selection({ range })), ...FILTERS.map(selection), ...INVALID, {}, []],
  operation: '/report/activityRange',
});
