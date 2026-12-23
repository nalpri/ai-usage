import { describe, expect, test } from 'bun:test';
import { digestJson, type JsonValue } from '../digest';
import type { StepsAction } from './action';
import { operationsAskedFor } from './exercised';
import { atPlaces } from './places';
import { assertInterruptible, inputOf } from './replay';
import { type Ask, performSteps, type StepPerformer, withAnswers } from './steps';

const cli = (word: string) => ({ arguments: [word], kind: 'cli' }) as const;
const status = { kind: 'engine-http', requests: [{ method: 'GET', path: '/v1/status' }] } as const;

/** Tells in which order things begin and end. */
const recording = ({ engineEnds = false } = {}) => {
  const told: string[] = [];
  const performer: StepPerformer = {
    beside: async (during) => {
      const ask: Ask = async (requests) => {
        await Promise.resolve();
        told.push(requests.length === 0 ? 'idle' : 'asked');
        return requests.map(({ path }) => path);
      };
      return engineEnds ? { result: null, server: 'ended' } : { result: await during(ask), server: 'served' };
    },
    perform: async (step) => {
      const [word = ''] = step.kind === 'cli' ? step.arguments : [];
      told.push(`${word} begins`);
      await Promise.resolve();
      told.push(`${word} ends`);
      return word;
    },
  };
  return { performer, told };
};

const perform = async (action: Omit<StepsAction, 'kind'>, options?: { readonly engineEnds: boolean }) => {
  const { performer, told } = recording(options);
  return { result: await performSteps({ kind: 'steps', ...action }, performer), told };
};

describe('the steps of one action', () => {
  test('follow each other in the order they are written, whatever their names', async () => {
    const { result, told } = await perform({ steps: { b: cli('first'), a: cli('second') } });
    expect(result).toEqual({ steps: { a: 'second', b: 'first' } });
    expect(told).toEqual(['first begins', 'first ends', 'second begins', 'second ends']);
  });

  test('begin together when they are asked for at once', async () => {
    const { told } = await perform({ atOnce: true, steps: { a: cli('first'), b: cli('second') } });
    expect(told.slice(0, 2)).toEqual(['first begins', 'second begins']);
  });

  test('share one engine, which has nothing left to do between them', async () => {
    const { result, told } = await perform({ besideEngine: true, steps: { a: cli('first'), b: status } });
    expect(result).toEqual({ engine: 'served', steps: { a: 'first', b: { responses: ['/v1/status'] } } });
    expect(told).toEqual(['idle', 'first begins', 'first ends', 'idle', 'asked', 'idle']);
  });

  test('leave no answer when the engine ended before them', async () => {
    const { result } = await perform({ besideEngine: true, steps: { a: cli('first') } }, { engineEnds: true });
    expect(result).toEqual({ engine: 'ended', steps: null });
  });

  test('repeat what an earlier one was answered, wherever they need it', () => {
    const earlier = { start: { stdout: { job: { jobId: 'one' }, routes: ['first', 'second'] } } };
    const repeating = (word: string) => withAnswers(cli(word), earlier);
    expect(repeating('<from start: stdout/job/jobId>/<from start: stdout/routes/1>')).toEqual(cli('one/second'));
    // Nobody is asked for less than was meant without its being seen.
    expect(repeating('<from start: stdout/job/state>')).toEqual(cli('nothing-was-answered'));
    expect(repeating('<from stop: stdout/job>')).toEqual(cli('nothing-was-answered'));
  });

  test('are asked again until they are answered what was waited for', async () => {
    const answers = [
      { isReserved: true, state: 'starting' },
      { isReserved: false, state: 'running' },
      { isReserved: true, state: 'running' },
      { isReserved: true, state: 'finished' },
    ];
    let asked = 0;
    const { performer } = recording();
    const result = await performSteps(
      { kind: 'steps', steps: { status: { ...cli('status'), until: { isReserved: true, state: 'running' } } } },
      {
        ...performer,
        perform: () => {
          asked += 1;
          return Promise.resolve(answers[asked - 1] ?? null);
        },
      },
    );
    expect(result).toEqual({ steps: { status: { isReserved: true, state: 'running' } } });
    expect(asked).toBe(3);
  });

  test('count each for what it asks, and the engine beside them too', () => {
    const steps = { a: cli('machine'), b: status };
    expect(operationsAskedFor({ kind: 'steps', steps })).toEqual([
      'cli.command/Machine',
      'engine.mode/serve',
      'engine.endpoint/GET /v1/status',
    ]);
    expect(operationsAskedFor({ besideEngine: true, kind: 'steps', steps: { a: cli('machine') } })).toEqual([
      'engine.mode/serve',
      'cli.command/Machine',
    ]);
  });

  test('are each an input, without what they repeat of an answer', () => {
    const asking = (word: string, cursor: JsonValue): JsonValue =>
      inputOf({
        kind: 'steps',
        steps: {
          a: cli(word),
          b: { calls: [{ answered: ['cursor'], input: { cursor }, procedure: 'quota.history' }], kind: 'procedures' },
        },
      });
    expect(asking('one', 'x')).toEqual(asking('one', 'y'));
    expect(asking('one', 'x')).not.toEqual(asking('two', 'x'));
  });

  test('are another input in another order, unless they begin together', () => {
    const asked = (words: readonly string[], more: Omit<StepsAction, 'kind' | 'steps'> = {}): string =>
      digestJson(
        inputOf({ kind: 'steps', ...more, steps: Object.fromEntries(words.map((word) => [word, cli(word)])) }),
      );
    expect(asked(['one', 'two'])).not.toBe(asked(['two', 'one']));
    expect(asked(['one', 'two'], { atOnce: true })).toBe(asked(['two', 'one'], { atOnce: true }));
  });

  test('cannot hide a point to be killed at', () => {
    const killed = { interruptedAt: 'publication', kind: 'engine-once', request: '' } as const;
    expect(() => assertInterruptible({ id: 'one' }, { kind: 'steps', steps: { a: killed } })).toThrow(
      expect.objectContaining({ code: 'replay.undeclared-interruption' }),
    );
  });
});

test('the home directory a scenario names is where the implementation has its own', () => {
  const said = { b: ['<home>/a', 'x <home>'], a: 1 };
  const placed = atPlaces(said, { home: '/work/home' });
  expect(placed).toEqual({ a: 1, b: ['/work/home/a', 'x /work/home'] });
  // Steps are performed in the order they are written.
  expect(Object.keys(placed)).toEqual(['b', 'a']);
});
