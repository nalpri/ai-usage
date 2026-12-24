import { expect, test } from 'bun:test';
import type { JsonValue } from '../digest';
import type { Found } from '../sandbox/discovery';
import { DEFAULT_LAYOUT } from '../sandbox/environment';
import type { RunningStep, Sandbox, StepRequest, StepResult } from '../sandbox/sandbox';
import { type ProductAction, valueAt } from './action';
import { referenceAdapter } from './adapter';

const ended = (stdout: string): StepResult => ({
  durationMs: 0,
  ending: 'exited',
  exitCode: 0,
  stderr: '',
  stdout,
});

const ACCEPTED = { body: JSON.stringify({ commandId: 'first', ok: true }), headers: {}, status: 200 };

/** A sandbox in which each start of an engine finds the next of these documents. It keeps what it was asked to start. */
const sandboxFinding = (documents: readonly Found[], ends: readonly JsonValue[] = []) => {
  const started: StepRequest[] = [];
  let found = 0;
  const outputOf = ({ command }: StepRequest): string | null => {
    if (command.some((part) => part.endsWith('/discovery-check.ts'))) {
      found += 1;
      return JSON.stringify(documents[found - 1]);
    }
    if (command.some((part) => part.endsWith('/command-ends.ts'))) {
      return JSON.stringify(ends);
    }
    return command.some((part) => part.endsWith('/http-client.ts')) ? JSON.stringify([ACCEPTED]) : null;
  };
  const sandbox: Sandbox = {
    adopter: 1,
    arrivals: () => [],
    calls: () => [],
    close: () => Promise.resolve(),
    endLeftovers: () => Promise.resolve(0),
    layout: DEFAULT_LAYOUT,
    members: () => [],
    run: () => Promise.reject(new Error('Nothing is run to its end here.')),
    start: (request): RunningStep => {
      started.push(request);
      const { promise, resolve } = Promise.withResolvers<StepResult>();
      const output = outputOf(request);
      if (output !== null) {
        resolve(ended(output));
      }
      return {
        finished: promise,
        pid: () => Promise.resolve(1),
        signal: () => Promise.resolve(resolve(ended(''))),
        startedAtMs: 0,
      };
    },
    world: { effects: '/none', root: '/none', tools: '/none', work: '/none' },
    write: () => Promise.resolve(),
  };
  return { sandbox, started };
};

const ASKING: ProductAction = { kind: 'engine-http', requests: [] };
const perform = (sandbox: Sandbox, action: ProductAction = ASKING): Promise<JsonValue> =>
  referenceAdapter.perform(sandbox, action, {
    action: 'served',
    clock: { at: '2026-07-15T10:00:00.000Z', mode: 'frozen' },
    timeZone: 'UTC',
  });

/** The time that each start gave a document that is there to become right. */
const timesGiven = (started: readonly StepRequest[]): number[] =>
  started.flatMap(({ command }) =>
    command.some((part) => part.endsWith('/discovery-check.ts')) ? [Number(command.at(-1))] : [],
  );
const refused = (thereMs: number): Found => ({ canBeAsked: true, refusal: 'never-published', thereMs });

test('the starts of one replay share the time in which their documents may become right', async () => {
  const right = { canBeAsked: true, refusal: null, thereMs: 9000 };
  const { sandbox, started } = sandboxFinding([right, refused(15_000), refused(4000), refused(4000), right]);
  for (let start = 0; start < 5; start += 1) {
    // Each action is given the sandbox in another wrapping, which listens to what is said in it.
    await perform({ ...sandbox });
  }
  expect(timesGiven(started)).toEqual([20_000, 20_000, 5000, 1000, 0]);
  const other = sandboxFinding([right]);
  await perform(other.sandbox);
  expect(timesGiven(other.started)).toEqual([20_000]);
});

test('an engine whose document holds no token is not asked, and the action says why', async () => {
  const asked = (started: readonly StepRequest[]): boolean =>
    started.some(({ command }) => command.some((part) => part.endsWith('/http-client.ts')));
  const server = { ending: 'exited', exitCode: 0, stderr: '', stdout: '' };

  const wrong = sandboxFinding([refused(0)]);
  expect(await perform(wrong.sandbox)).toEqual({
    responses: [],
    server: { ...server, discovery: 'never-published' },
  });
  expect(asked(wrong.started)).toBe(true);

  const without = { canBeAsked: false, refusal: 'wrong-token', thereMs: 260 };
  const told = { ...server, discovery: 'wrong-token' };
  const direct = sandboxFinding([without]);
  expect(await perform(direct.sandbox)).toEqual({ responses: null, server: told });
  expect(asked(direct.started)).toBe(false);
  const beside = sandboxFinding([without]);
  expect(await perform(beside.sandbox, { besideEngine: true, kind: 'web', requests: [] })).toEqual({
    engine: told,
    responses: null,
    server: null,
  });
  expect(asked(beside.started)).toBe(false);
});

const COMMAND: ProductAction = {
  kind: 'engine-http',
  requests: [{ body: '{}', headers: {}, method: 'POST', path: '/v1/commands' }],
};
const FOUND: Found = { canBeAsked: true, refusal: null, thereMs: 0 };

test('how a command ended is told with the answers, however often and whichever it was', async () => {
  const end = { command: 'publish', commandId: 'first', state: 'succeeded' };
  const other = { ...end, commandId: 'another' };
  const third = { ...end, command: 'detect-all', commandId: 'a third' };
  const endsAfter = async (ends: readonly JsonValue[]) => {
    const result = await perform(sandboxFinding([FOUND], ends).sandbox, COMMAND);
    return { ofCommands: valueAt(result, ['ends']), told: valueAt(result, ['server', 'ends']) };
  };
  expect(await endsAfter([end])).toEqual({ ofCommands: [[end]], told: [end] });
  expect(await endsAfter([other, end, end])).toEqual({ ofCommands: [[end, end]], told: [end, end, other] });
  // Two commands that others sent may end in any order.
  expect(await endsAfter([other, third])).toEqual({ ofCommands: [[]], told: [third, other] });
  expect(await endsAfter([])).toEqual({ ofCommands: [[]], told: [] });
});

test('one replay waits only once for a command that never ends', async () => {
  const { sandbox, started } = sandboxFinding([FOUND, FOUND], []);
  await perform({ ...sandbox }, COMMAND);
  await perform({ ...sandbox }, COMMAND);
  const given = started
    .filter(({ command }) => command.some((part) => part.endsWith('/command-ends.ts')))
    .map(({ stdin = '' }) => (JSON.parse(stdin) as { readonly timeoutMs: number }).timeoutMs);
  // Each asks a second time once all is done, for every end there was.
  expect(given).toEqual([20_000, 1000, 1000, 1000]);
});
