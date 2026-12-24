import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { concurrently } from '../concurrently';
import { canonicalJson, type JsonValue } from '../digest';
import { assertPublishable } from '../evidence';
import { type ActionRecord, type Observation, recordOf } from './action';
import { alterOnce } from './alterations';
import { compareObservations, placesOf, rejectionsOf } from './comparison';
import { withCorrespondingIdentifiers } from './correspondence';
import { describeDifferences } from './judge';
import { NORMALIZATIONS, normalization } from './normalizations';
import type { Scenario } from './replay';

const action = (name: string, change: Partial<ActionRecord> = {}): ActionRecord => ({
  calls: [],
  clock: { at: '2026-07-15T10:00:00.000Z', mode: 'frozen' },
  files: [],
  leftRunning: 0,
  name,
  result: null,
  store: { exists: true, integrity: 'ok', isPrivate: true, userVersion: 5 },
  stored: 'unchanged',
  ...change,
});

const observation = (...actions: readonly ActionRecord[]): Observation => ({
  actions,
  exercised: [],
  fixtureSha256: 'a',
  inputsSha256: 'a',
  scenario: 'test',
  slowLogs: [],
});

const scenario: Scenario = {
  cases: [{ expected: 1, id: 'test/one', project: (seen) => recordOf(seen, 'read').result }],
  fixture: { files: {}, id: 'test', tools: {}, version: 1 },
  id: 'test',
  perform: () => Promise.resolve(),
};

const rejections = (reference: Observation, candidate: Observation) =>
  rejectionsOf(compareObservations(scenario, reference, candidate));

describe('a comparison', () => {
  test('names the action and the part of it that differ, once each', () => {
    const reference = observation(action('read', { result: 1 }), action('write', { result: { a: 1, b: 2 } }));
    const candidate = observation(
      action('read', { result: 1 }),
      action('write', { leftRunning: 1, result: { a: 2, b: 3 }, stored: 'changed' }),
    );
    expect(rejections(reference, reference)).toEqual([]);
    expect(rejections(reference, candidate)).toEqual([
      { code: 'parity.left-running', identity: 'test/parity/write' },
      { code: 'parity.result', identity: 'test/parity/write' },
      { code: 'parity.stored', identity: 'test/parity/write' },
    ]);
  });

  test('tells the first place of each rejection, and no value', () => {
    const reference = observation(action('read', { result: 1 }), action('write', { result: { a: 1, b: 2 } }));
    const candidate = observation(action('read', { result: 1 }), action('write', { result: { a: 2, b: 3 } }));
    expect(placesOf(compareObservations(scenario, reference, candidate))).toEqual({
      'parity.result test/parity/write': '/a',
    });
  });

  test('does not publish a private path that a place is made of', () => {
    const at = (key: string) =>
      placesOf(
        compareObservations(
          scenario,
          observation(action('read', { result: 1 }), action('write', { result: { [key]: 1 } })),
          observation(action('read', { result: 1 }), action('write', { result: { [key]: 2 } })),
        ),
      );
    expect(() => assertPublishable('Places', at('/home/someone/file'))).toThrow('names a host path');
    expect(() => assertPublishable('Places', at('/work/home/file'))).not.toThrow();
  });

  test('holds the candidate to the facts of the scenario even where the reference shares its fault', () => {
    const wrong = observation(action('read', { result: 2 }));
    expect(rejections(wrong, wrong)).toEqual([{ code: 'invariant', identity: 'test/one' }]);
  });

  test('looks at all that an action wrote, whatever a later one does to it', () => {
    const having = (written: JsonValue) => observation(action('read', { result: 1, stored: 'changed', written }));
    expect(rejections(having({ tables: { a: [1] } }), having({ tables: { a: [2] } }))).toEqual([
      { code: 'parity.stored', identity: 'test/parity/read' },
    ]);
  });

  test('is not misled by an identifier of a private file', () => {
    const having = (file: string, result: string) =>
      observation(action('read', { files: [{ change: 'added', path: `<logs>/${file}` }], result }));
    const found = compareObservations(scenario, having('<id 1>', '<id 2>'), having('<id 5>', '<id 5>'));
    expect(rejectionsOf(found.filter(({ reason }) => reason !== 'invariant'))).toEqual([]);
  });

  test('finds the rows of a table again wherever another name puts them', () => {
    const having = (first: string, second: string, mode: string) => {
      const rows = [
        { revision: first, title: 'same' },
        { revision: second, title: 'same' },
      ];
      const written = { tables: { revisions: rows }, version: 5 };
      const files = [{ change: 'added', path: `<logs>/${second}` }] as const;
      return observation(action('read', { files, result: [mode, second, first], stored: 'changed', written }));
    };
    const found = compareObservations(scenario, having('<id 1>', '<id 2>', 'a'), having('<id 2>', '<id 1>', 'a'));
    expect(rejectionsOf(found.filter(({ reason }) => reason !== 'invariant'))).toEqual([]);
  });

  test('shows the start of a side too long to be evidence', () => {
    const long = 'x'.repeat(5000);
    const [found] = compareObservations(
      scenario,
      observation(action('read', { result: long })),
      observation(action('read', { result: 1 })),
    );
    expect(canonicalJson(describeDifferences(found === undefined ? [] : [found])).length).toBeLessThan(2000);
  });

  test('leaves out private files and no other', () => {
    const reference = observation(action('read', { result: 1 }));
    const having = (file: string) =>
      observation(action('read', { files: [{ change: 'added', path: file }], result: 1 }));
    expect(rejections(reference, having('<logs>/today.ndjson'))).toEqual([]);
    expect(rejections(reference, having('<home>/.config/ai-usage/engine/state.json'))).toEqual([]);
    expect(rejections(reference, having('<home>/.config/ai-usage/engine.json'))).toHaveLength(1);
    expect(rejections(reference, having('<home>/.claude/note'))).toHaveLength(1);
  });
});

describe('corresponding identifiers', () => {
  const matched = (reference: JsonValue, candidate: JsonValue) =>
    withCorrespondingIdentifiers([reference], [candidate])[0];

  test('are named as in the reference whatever their number', () => {
    expect(matched(['<id 1>', 'in <id 2>', '<id 1>'], ['<id 7>', 'in <id 4>', '<id 7>'])).toEqual([
      '<id 1>',
      'in <id 2>',
      '<id 1>',
    ]);
  });

  test('do not excuse a reference to another object', () => {
    expect(matched(['<id 1>', '<id 2>', '<id 1>'], ['<id 1>', '<id 2>', '<id 2>'])).toEqual([
      '<id 1>',
      '<id 2>',
      '<id 2>',
    ]);
    expect(matched(['<id 1>', '<id 2>'], ['<id 1>', '<id 1>'])).toEqual(['<id 1>', '<id 1>']);
  });

  test('leave one too many without a name of the reference', () => {
    expect(matched({ a: '<id 1>', c: '<id 2>' }, { a: '<id 1>', b: '<id 2>', c: '<id 3>' })).toEqual({
      a: '<id 1>',
      b: '<unmatched id 2>',
      c: '<id 2>',
    });
  });
});

describe('identifiers of a list', () => {
  const row = (id: number, name: string) => ({ id: `<id ${id}>`, name });

  test('are found by what stands beside them, so that a row too many shifts no other', () => {
    const [found] = withCorrespondingIdentifiers(
      [[row(1, 'a'), row(2, 'b')]],
      [[row(7, 'new'), row(8, 'a'), row(9, 'b')]],
    );
    expect(found).toEqual([{ id: '<unmatched id 7>', name: 'new' }, row(1, 'a'), row(2, 'b')]);
  });

  test('that already correspond tell the entries of a later list apart', () => {
    const later = (thread: number, other: number) => ({ id: `<id ${other}>`, thread: `<id ${thread}>` });
    const found = withCorrespondingIdentifiers(
      [[row(1, 'a'), row(2, 'b')], [later(1, 3), later(2, 4)], '<id 4>'],
      [[row(1, 'a'), row(2, 'b')], [later(1, 3), later(1, 4), later(2, 5)], '<id 5>'],
    );
    expect(found.slice(1)).toEqual([
      [later(1, 3), { id: '<unmatched id 4>', thread: '<id 1>' }, later(2, 4)],
      '<id 4>',
    ]);
  });

  test('are found in the keys of an object whatever they hold', () => {
    const keyed = (one: number, other: number, inOne: number, inOther: number) => ({
      [`<id ${one}>`]: row(inOne, 'a'),
      [`<id ${other}>`]: row(inOther, 'b'),
    });
    expect(withCorrespondingIdentifiers([keyed(1, 2, 3, 4)], [keyed(2, 1, 4, 3)])).toEqual([keyed(1, 2, 3, 4)]);
  });

  test('are found in the keys of an object', () => {
    expect(withCorrespondingIdentifiers([{ '<id 1>': 1, '<id 2>': 2 }], [{ '<id 5>': 2, '<id 6>': 1 }])).toEqual([
      { '<id 1>': 1, '<id 2>': 2 },
    ]);
  });
});

describe('a rule of the comparison', () => {
  let scratch = '';

  beforeEach(async () => {
    scratch = await mkdtemp(path.join(tmpdir(), 'verification-rules-'));
  });

  afterEach(() => rm(scratch, { force: true, recursive: true }));

  test('is caught when it hides a real difference, reports a permitted one or shows nothing', async () => {
    const lowercase = (value: string) => value.toLowerCase();
    const rule = (from: string, permitted: Record<string, string>, near: Record<string, string>) =>
      normalization('test', 'test', () => ({ from, near, normalize: lowercase, permitted })).faults(scratch);
    expect(await rule('a', { capital: 'A' }, { other: 'b' })).toEqual([]);
    expect(await rule('a', { other: 'b' }, { capital: 'A' })).toEqual(['other: reported', 'capital: hidden']);
    expect(await rule('a', { same: 'a' }, { other: 'b' })).toEqual(['same: no variation at all']);
    expect(await rule('a', {}, { other: 'b' })).toEqual(['nothing demonstrated']);
  });

  test('holds, for each one there is', async () => {
    const faults = await Promise.all(NORMALIZATIONS.map((rule) => rule.faults(scratch)));
    expect(faults.flat()).toEqual([]);
  });
});

describe('a deliberate fault', () => {
  test('alters one place or is refused', () => {
    expect(alterOnce('a < b', '<', '$&')).toBe('a $& b');
    for (const text of ['a', 'a < b < c']) {
      expect(() => alterOnce(text, '<', '>')).toThrow('occurs');
    }
  });
});

describe('concurrent work', () => {
  test('keeps the order of its inputs and never exceeds its limit', async () => {
    let underWay = 0;
    let most = 0;
    const outputs = await concurrently([3, 1, 2, 0], 2, async (delay) => {
      underWay += 1;
      most = Math.max(most, underWay);
      await Bun.sleep(delay);
      underWay -= 1;
      return delay * 10;
    });
    expect(outputs).toEqual([30, 10, 20, 0]);
    expect(most).toBe(2);
  });

  test('fails with the first failure, once nothing is under way and without starting more', async () => {
    const [started, ended]: [number[], number[]] = [[], []];
    const work = async (value: number) => {
      started.push(value);
      await Bun.sleep(value);
      ended.push(value);
      if (value === 1) {
        throw new Error(`no ${value}`);
      }
    };
    await expect(concurrently([1, 20, 3, 4], 2, work)).rejects.toThrow('no 1');
    expect(started).toEqual([1, 20]);
    expect(ended).toEqual([1, 20]);
  });
});
