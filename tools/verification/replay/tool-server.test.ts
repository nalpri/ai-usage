import { describe, expect, test } from 'bun:test';
import path from 'node:path';
import { INNER } from '../sandbox/environment';
import type { StepResult } from '../sandbox/sandbox';
import type { ConversationAction } from './action';
import { converse } from './tool-server';

/** Runs the client outside a sandbox, where its program and Bun have other places. */
const run = async (
  command: readonly string[],
  { input }: { readonly input: unknown },
): Promise<Pick<StepResult, 'ending' | 'exitCode' | 'stderr' | 'stdout'>> => {
  const verifier = path.join(import.meta.dir, '..', 'sandbox');
  const placed = command.map((word) => word.replace(INNER.bun, process.execPath).replace(INNER.verifier, verifier));
  const client = Bun.spawn(placed, { stderr: 'pipe', stdin: new Blob([JSON.stringify(input)]), stdout: 'pipe' });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(client.stdout).text(),
    new Response(client.stderr).text(),
    client.exited,
  ]);
  return { ending: 'exited', exitCode, stderr, stdout };
};

/** Answers each question with what it was asked, then does what the test wants of it. */
const server = (onMessage: string, onEnd = ''): string[] => [
  process.execPath,
  '-e',
  `const say = (message) => console.log(typeof message === 'string' ? message : JSON.stringify(message));
  for await (const line of console) {
    if (line !== '') {
      const message = JSON.parse(line);
      ${onMessage}
    }
  }
  ${onEnd}`,
];

const question = (id: number) => ({ id, jsonrpc: '2.0', method: 'synthetic' });
const talkTo = (command: readonly string[], action: Omit<ConversationAction, 'kind'>) =>
  converse(command, { ...action, kind: 'mcp' }, run);

describe('a conversation with the tool server', () => {
  test('reads the value a tool answers with, and waits for it before the next question', async () => {
    const told = server(`await Bun.sleep(message.id === 1 ? 50 : 0);
    say({ id: message.id, result: { content: [{ text: '{"b":1,"a":[]}', type: 'text' }] } });`);
    expect(await talkTo(told, { messages: [question(1), question(2)] })).toEqual({
      ending: 'exited',
      exitCode: 0,
      messages: [1, 2].map((id) => ({ id, result: { content: [{ text: { a: [], b: 1 }, type: 'text' }] } })),
      stderr: '',
      unanswered: [],
    });
  });

  test('keeps what is no message, and how the server ended', async () => {
    const told = server(
      "say('ready'); say({ id: message.id, result: {} });",
      "console.error('told ' + process.env.SYNTHETIC); process.exitCode = 3;",
    );
    expect(await talkTo(told, { env: { SYNTHETIC: 'by its client' }, messages: [question(1)] })).toEqual({
      ending: 'exited',
      exitCode: 3,
      messages: ['ready', { id: 1, result: {} }],
      stderr: 'told by its client',
      unanswered: [],
    });
  });

  test('says which question a server left without an answer when it ended', async () => {
    const told = server('process.exit(4);');
    expect(await talkTo(told, { messages: [question(1)] })).toMatchObject({
      exitCode: 4,
      messages: [],
      unanswered: [1],
    });
  });

  test('has no order between questions asked at once', async () => {
    const told = server('setTimeout(say, message.id === 1 ? 50 : 0, { id: message.id, result: {} });');
    expect(await talkTo(told, { hangsUp: true, messages: [question(1), question(2)] })).toMatchObject({
      messages: [
        { id: 1, result: {} },
        { id: 2, result: {} },
      ],
      unanswered: [],
    });
  });
});
