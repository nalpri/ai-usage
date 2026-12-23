import { describe, expect, test } from 'bun:test';
import type { JsonValue } from '../digest';
import { type Observation, recordOf, valueAt } from './action';
import { conversationsOf } from './conversations';
import { differences } from './difference';
import { missedCases, rejectDisagreement } from './judge';
import { labelOpaqueIdentifiers, sortRows } from './opaque';

const A = 'aaaaaaaa-0000-4000-8000-000000000001';
const B = 'bbbbbbbb-0000-4000-8000-000000000002';
const NONE: ReadonlySet<string> = new Set();

describe('opaque identifiers', () => {
  test('keep every reference between their uses', () => {
    const run = (first: string, second: string) =>
      labelOpaqueIdentifiers({ current: first, history: [second, first], note: `revision ${second}` }, NONE);
    expect(run(A, B)).toEqual({ current: '<id 1>', history: ['<id 2>', '<id 1>'], note: 'revision <id 2>' });
    expect(run(A, B)).toEqual(run(B, A));
    expect(run(A, A)).not.toEqual(run(A, B));
  });

  test('are labelled in one order whatever the order of the keys', () => {
    expect(labelOpaqueIdentifiers({ one: A, two: B }, NONE)).toEqual(labelOpaqueIdentifiers({ two: B, one: A }, NONE));
  });

  test('that the fixture declares stay as they are', () => {
    expect(labelOpaqueIdentifiers([A, B], new Set([A]))).toEqual([A, '<id 1>']);
  });

  test('inside a page cursor leave its position readable', () => {
    expect(labelOpaqueIdentifiers('sq1.0123456789abcdef.7', NONE)).toBe('sq1.<id 1>.7');
  });

  test('do not decide the order of stored rows', () => {
    const rows = (first: string, second: string): JsonValue[] => [
      { id: first, value: 2 },
      { id: second, value: 1 },
    ];
    const values = (sorted: readonly JsonValue[]) => sorted.map((row) => valueAt(row, ['value']));
    expect(values(sortRows(rows(A, B)))).toEqual(values(sortRows(rows(B, A))));
  });
});

describe('differences', () => {
  test('tell an absent value from a null one and from an empty one', () => {
    expect(differences({ a: null, b: '', c: [] }, { b: '', c: [] })).toEqual([
      { expected: null, observed: undefined, path: '/a' },
    ]);
    expect(differences({ a: [] }, { a: null })).toHaveLength(1);
    expect(differences({ a: 0 }, { a: null })).toHaveLength(1);
  });

  test('ignore the order of keys and keep the order of a sequence', () => {
    expect(differences({ a: 1, b: 2 }, { b: 2, a: 1 })).toEqual([]);
    expect(differences([1, 2], [2, 1]).map(({ path }) => path)).toEqual(['/0', '/1']);
  });

  test('name the place of each one, whatever the key', () => {
    expect(differences({ 'a/b~c': [1, { d: 2 }] }, { 'a/b~c': [1, { d: 3 }, 4] }).map(({ path }) => path)).toEqual([
      '/a~1b~0c/1/d',
      '/a~1b~0c/2',
    ]);
  });
});

describe('conversations', () => {
  const call = (process: number, method: string | null) => ({
    arguments: ['app-server'],
    method,
    process,
    tool: 'codex',
  });

  test('are the same however two started tools are interleaved', () => {
    const one = [call(1, null), call(1, 'initialize'), call(1, 'read'), call(2, null), call(2, 'initialize')];
    const other = [call(8, null), call(9, null), call(9, 'initialize'), call(8, 'initialize'), call(9, 'read')];
    expect(conversationsOf(one)).toEqual(conversationsOf(other));
  });

  test('differ when the methods of one tool come in another order', () => {
    const inOrder = [call(1, null), call(1, 'initialize'), call(1, 'read')];
    const reversed = [call(1, null), call(1, 'read'), call(1, 'initialize')];
    expect(conversationsOf(inOrder)).not.toEqual(conversationsOf(reversed));
  });
});

describe('a judged observation', () => {
  const observation = (result: JsonValue): Observation => ({
    actions: [
      { calls: [], clock: { at: '2026-07-15T10:00:00.000Z', mode: 'frozen' }, files: [], name: 'read', result },
    ],
    fixtureSha256: '0',
    scenario: 'test',
  });

  test('names the case it misses', () => {
    const scenario = {
      cases: [
        { expected: 1, id: 'test/value', project: (seen: Observation) => recordOf(seen, 'read').result },
        { expected: 'read', id: 'test/name', project: (seen: Observation) => recordOf(seen, 'read').name },
      ],
      fixture: { files: {}, id: 'test', tools: {}, version: 1 as const },
      id: 'test',
      perform: () => Promise.resolve(),
    };
    expect(missedCases(scenario, observation(1))).toEqual([]);
    expect(missedCases(scenario, observation(2)).map(({ id }) => id)).toEqual(['test/value']);
  });

  test('disagrees with another by anything it holds', () => {
    expect(rejectDisagreement(observation({ exitCode: 1 }), observation({ exitCode: 1 }))).toEqual([]);
    expect(rejectDisagreement(observation({ exitCode: 1 }), observation({ exitCode: 2 }))).toEqual([
      { code: 'replay.runs-disagree', identity: 'test' },
    ]);
  });

  test('cannot be asked for an action that never ran', () => {
    expect(() => recordOf(observation(null), 'write')).toThrow('Scenario test has no action write.');
  });
});
