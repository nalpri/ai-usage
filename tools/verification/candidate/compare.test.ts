import { describe, expect, test } from 'bun:test';
import type { JsonValue } from '../digest';
import { VerificationRefusal } from '../refusal';
import type { ActionRecord, Observation } from '../replay/action';
import type { Scenario } from '../replay/replay';
import { compareRuns } from './compare';
import { judgeRuns } from './judge';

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

const observation = (results: Readonly<Record<string, JsonValue>>, slowLogs: readonly string[] = []): Observation => ({
  actions: Object.entries(results).map(([name, result]) => action(name, result)),
  exercised: [],
  fixtureSha256: '0',
  inputsSha256: '0',
  scenario: 'test',
  slowLogs,
});

const scenario: Scenario = {
  cases: [
    {
      expected: 2,
      id: 'test/listed',
      project: ({ actions }) => actions.find(({ name }) => name === 'list')?.result ?? null,
    },
  ],
  fixture: { files: {}, id: 'test', tools: {}, version: 1 },
  id: 'test',
  perform: () => Promise.resolve(),
};

/** What is rejected with the runs in this order, and with them in the other one. */
const rejected = (reference: Observation, one: Observation, other: Observation): string[][] =>
  (
    [
      [one, other],
      [other, one],
    ] as const
  ).map((runs) =>
    compareRuns(scenario, reference, runs, [])
      .rejections.map(({ code, identity }) => `${code} ${identity}`)
      .sort(),
  );
/** The order of the runs decides nothing. */
const always = (...rejections: string[]): string[][] => [rejections, rejections];

describe('two runs of a candidate', () => {
  const reference = observation({ list: 2, publish: ['<id 1>'], read: '<id 1>' });

  test('pass when both do what the reference does', () => {
    expect(rejected(reference, reference, reference)).toEqual(always());
  });

  test('are both compared with the reference where they read alike', () => {
    // With one more identifier before it, the same words name another one.
    const right = observation({ list: 2, publish: ['<id 2>', '<id 1>'], read: '<id 2>' });
    const wrong = observation({ list: 2, publish: ['<id 1>', '<id 2>'], read: '<id 2>' });
    const other = observation({ list: 2, publish: ['<id 2>', '<id 1>'], read: '<id 2>' });
    expect(rejected(other, right, wrong)).toEqual(
      always('parity.result test/parity/read', 'replay.runs-disagree test/parity/publish'),
    );
  });

  test('are rejected for an action that only one of them performed', () => {
    const { list: _, ...others } = { list: 2, publish: ['<id 1>'], read: '<id 1>' };
    expect(rejected(reference, reference, observation(others))).toEqual(
      always(
        'replay.runs-disagree test/listed',
        'replay.runs-disagree test/parity/list',
        'replay.runs-disagree test/parity/publish',
        'replay.runs-disagree test/parity/read',
      ),
    );
  });

  test('may have a slow log, unless both have and the reference has none', () => {
    const slow = { ...reference, slowLogs: ['read'] };
    expect(rejected(reference, reference, slow)).toEqual(always());
    expect(rejected(slow, slow, slow)).toEqual(always());
    expect(rejected(reference, slow, { ...slow, slowLogs: ['list'] })).toEqual(always('candidate.slow-log test'));
  });
});

describe('two runs that give nothing to compare', () => {
  const unreadable = { error: new VerificationRefusal('replay.store-unreadable', 'The store cannot be read.') };
  const unknown = { error: new Error('The disk is full.') };
  const verdictOf = (first: typeof unknown, second: typeof unknown): string =>
    judgeRuns(scenario, { candidate: [first, second], reference: { observation: observation({ list: 2 }) } }, [])
      .verdict;

  test('fail the candidate for what is held against it, whichever run came first', () => {
    expect([verdictOf(unreadable, unknown), verdictOf(unknown, unreadable)]).toEqual(['fail', 'fail']);
    expect(verdictOf(unknown, unknown)).toBe('invalid');
  });
});
