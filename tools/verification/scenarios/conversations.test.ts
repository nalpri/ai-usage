import { expect, test } from 'bun:test';
import type { JsonValue } from '../digest';
import { performSteps } from '../replay/steps';
import { askUntil, SPOKEN_VERSION, usesTool } from './conversations';

const GREETED = { id: 0, result: { protocolVersion: SPOKEN_VERSION } };
const saying = (state: string) => ({ id: 1, result: { content: [{ text: { state }, type: 'text' }] } });
const heard = (...messages: readonly JsonValue[]) => ({
  ending: 'exited',
  exitCode: 0,
  isLastLineEnded: true,
  messages,
  stderr: '',
  unanswered: [],
  unasked: [],
});
const STARTING = heard(GREETED, saying('starting'));
const RUNNING = heard(GREETED, saying('running'));

/** The conversation that is kept, and how many there were. */
const askedAbout = async (...conversations: readonly JsonValue[]) => {
  let asked = 0;
  const at = 'messages/1/result/content/0/text/state';
  const { steps } = (await performSteps(
    {
      kind: 'steps',
      steps: {
        status: askUntil(usesTool('status', {}), { holds: { [at]: 'running' }, meanwhile: { [at]: ['starting'] } }),
      },
    },
    {
      beside: () => Promise.reject(new Error('No engine is beside it.')),
      perform: () => {
        asked += 1;
        return Promise.resolve(conversations[asked - 1] ?? null);
      },
    },
  )) as { steps: { status: JsonValue } };
  return { asked, kept: steps.status };
};

test('a question is asked again in a new conversation while its answer is on the way', async () => {
  expect(await askedAbout(STARTING, STARTING, RUNNING)).toEqual({ asked: 3, kept: RUNNING });
});

test.each([
  [
    'whose answer is an error',
    heard(GREETED, { ...saying('starting'), result: { ...saying('starting').result, isError: true } }),
  ],
  ['whose greeting fails', heard({ error: { code: -32_603, message: 'Not ready' }, id: 0 }, saying('starting'))],
  ['with a line before the answer that is no message', heard(GREETED, 'ready', saying('starting'))],
  ['with one after it', heard(GREETED, saying('starting'), 'bye')],
  ['that is answered twice', { ...STARTING, unasked: [1] }],
  ['without the end of its last line', { ...STARTING, isLastLineEnded: false }],
])('a conversation %s is the last one, and is kept', async (_, flawed) => {
  expect(await askedAbout(STARTING, flawed, RUNNING)).toEqual({ asked: 2, kept: flawed });
});
