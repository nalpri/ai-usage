import { describe, expect, test } from 'bun:test';
import type { JsonValue } from '../digest';
import { type ActionRecord, type Observation, recordOf } from '../replay/action';
import type { Scenario } from '../replay/replay';
import { disputedCases } from './disputed-cases';

const action = (name: string, result: JsonValue): ActionRecord => ({
  calls: [],
  clock: { at: '2026-07-15T10:00:00.000Z', mode: 'frozen' },
  files: [],
  leftRunning: 0,
  name,
  result,
  store: { exists: false, integrity: null, isPrivate: true, userVersion: null },
  stored: 'unchanged',
});

const observation = (read: JsonValue, listed: JsonValue): Observation => ({
  actions: [action('read', read), action('list', listed)],
  exercised: [],
  fixtureSha256: '0',
  inputsSha256: '0',
  scenario: 'test',
  slowLogs: [],
});

const scenario: Scenario = {
  cases: [
    { expected: 1, id: 'test/value', project: (seen) => (recordOf(seen, 'read').result as { value: number }).value },
    { expected: 1, id: 'test/list', project: (seen) => recordOf(seen, 'list').result },
  ],
  fixture: { files: {}, id: 'test', tools: {}, version: 1 },
  id: 'test',
  perform: () => Promise.resolve(),
};

describe('the cases that two runs answer differently', () => {
  const run = observation({ said: 'a', value: 1 }, 1);

  test('are none when both runs did the same', () => {
    expect(disputedCases(scenario, run, observation({ said: 'a', value: 1 }, 1))).toEqual([]);
  });

  test('are those of the action that differs, and the stated ones that look at what differs', () => {
    expect(disputedCases(scenario, run, observation({ said: 'b', value: 1 }, 1))).toEqual(['test/parity/read']);
    expect(disputedCases(scenario, run, observation({ said: 'a', value: 2 }, 1))).toEqual([
      'test/value',
      'test/parity/read',
    ]);
    // An answer that nobody can read is another answer.
    expect(disputedCases(scenario, run, observation(null, 1))).toEqual(['test/value', 'test/parity/read']);
  });

  test('are all of them when the runs did not do the same', () => {
    const every = ['test/value', 'test/list', 'test/parity/read', 'test/parity/list'];
    const [read, list] = run.actions as [ActionRecord, ActionRecord];
    for (const other of [
      { ...run, actions: [read] },
      { ...run, actions: [list, read] },
      { ...run, actions: [read, { ...list, clock: { ...list.clock, at: '2026-07-15T10:00:01.000Z' } }] },
      { ...run, fixtureSha256: '1' },
    ]) {
      expect(disputedCases(scenario, run, other)).toEqual(every);
    }
  });
});
