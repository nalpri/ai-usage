import { expect, test } from 'bun:test';
import type { JsonValue } from '../digest';
import type { ActionRecord, Observation } from '../replay/action';
import { changedBetween } from './collections';

const action = (name: string, term: number, tables: Readonly<Record<string, JsonValue>>): ActionRecord => ({
  calls: [],
  clock: { at: '2026-07-15T10:00:00.000Z', mode: 'frozen' },
  files: [],
  leftRunning: 0,
  name,
  result: null,
  store: { exists: true, integrity: 'ok', isPrivate: true, userVersion: 5 },
  stored: 'changed',
  written: {
    tables: {
      served_report_current: [{ revision: 'one' }],
      served_report_revisions: [{ expires_at: term, published_at: term, revision: 'one', row_count: 1 }],
      served_session_model_filter_keys: [{ model_key: 'a', ordinal: 0, revision: 'one' }],
      served_session_model_segments: [{ model_key: 'a', ordinal: 0, revision: 'one', tok_in: 10 }],
      ...tables,
    },
  },
});

const reportAfter = (tables: Readonly<Record<string, JsonValue>>): JsonValue | undefined => {
  const observation: Observation = {
    actions: [action('before', 1, {}), action('after', 2, tables)],
    exercised: [],
    fixtureSha256: '0',
    inputsSha256: '0',
    scenario: 'test',
    slowLogs: [],
  };
  return changedBetween(observation, ['before', 'after']).report;
};

test('an unchanged report has the same models and the same tokens of each', () => {
  expect(reportAfter({})).toBe('the same');
  const segments = [{ model_key: 'a', ordinal: 0, revision: 'one', tok_in: 11 }];
  expect(reportAfter({ served_session_model_segments: segments })).toBe('another');
  const keys = [{ model_key: 'b', ordinal: 0, revision: 'one' }];
  expect(reportAfter({ served_session_model_filter_keys: keys })).toBe('another');
});
