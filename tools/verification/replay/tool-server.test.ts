import { describe, expect, test } from 'bun:test';
import path from 'node:path';
import { INNER } from '../sandbox/environment';
import type { StepResult } from '../sandbox/sandbox';
import { type ConversationAction, valueAt } from './action';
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
/** Long enough for a program to start, and short enough for a test to wait for what never comes. */
const LIMITS = { answerMs: 1500, conversationMs: 3000, endMs: 300, reportBytes: 30_000, streamBytes: 20_000 };
const talkTo = (command: readonly string[], action: Omit<ConversationAction, 'kind'>) =>
  converse(command, { ...action, kind: 'mcp' }, run, LIMITS);
/** What a conversation without any breach of the protocol reports beside its messages. */
const IN_ORDER = { ending: 'exited', exitCode: 0, isLastLineEnded: true, stderr: '', unanswered: [], unasked: [] };

describe('a conversation with the tool server', () => {
  test('reads the value a tool answers with, and waits for it before the next question', async () => {
    const told = server(`await Bun.sleep(message.id === 1 ? 50 : 0);
    say({ id: message.id, result: { content: [{ text: '{"b":1,"a":[]}', type: 'text' }] } });`);
    expect(await talkTo(told, { messages: [question(1), question(2)] })).toEqual({
      ...IN_ORDER,
      messages: [1, 2].map((id) => ({ id, result: { content: [{ text: { a: [], b: 1 }, type: 'text' }] } })),
    });
  });

  test('tells a value where its text belongs from the text of that value', async () => {
    const answer = (text: string): string[] =>
      server(`say({ id: message.id, result: { content: [{ text: ${text}, type: 'text' }] } });`);
    const [asText, asValue] = await Promise.all(
      [answer("'{}'"), answer('{}')].map((told) => talkTo(told, { messages: [question(1)] })),
    );
    expect(asText).toMatchObject({ messages: [{ result: { content: [{ text: {}, type: 'text' }] } }] });
    expect(asValue).toMatchObject({ messages: [{ result: { content: [{ insteadOfText: {}, type: 'text' }] } }] });
  });

  test('tells a text from the same one in quotation marks', async () => {
    const [plain, quoted] = await Promise.all(
      ["'no store'", "JSON.stringify('no store')"].map((text) =>
        talkTo(server(`say({ id: message.id, result: { content: [{ text: ${text} }], isError: true } });`), {
          messages: [question(1)],
        }),
      ),
    );
    expect(plain).toMatchObject({ messages: [{ result: { content: [{ text: 'no store' }] } }] });
    expect(quoted).toMatchObject({ messages: [{ result: { content: [{ text: '"no store"' }] } }] });
  });

  test('keeps what is no message, and how the server ended', async () => {
    const told = server(
      "say('ready'); say({ id: message.id, result: {} });",
      "console.error('told ' + process.env.LOG_LEVEL); process.exitCode = 3;",
    );
    expect(await talkTo(told, { env: { LOG_LEVEL: 'by its client' }, messages: [question(1)] })).toEqual({
      ...IN_ORDER,
      exitCode: 3,
      messages: ['ready', { id: 1, result: {} }],
      stderr: 'told by its client',
    });
  });

  test('gives the server no environment that a sandbox would refuse', async () => {
    const told = server('');
    for (const env of [{ SYNTHETIC: 'x' }, { AI_USAGE_CODEX_EXECUTABLE: '/usr/bin/codex' }]) {
      await expect(talkTo(told, { env, messages: [] })).rejects.toThrow();
    }
    expect(await talkTo(told, { env: { AI_USAGE_DELEGATION_DEPTH: '1' }, messages: [] })).toMatchObject(IN_ORDER);
  });

  test('says which question a server left without an answer when it ended', async () => {
    const told = server('process.exit(4);');
    expect(await talkTo(told, { messages: [question(1)] })).toMatchObject({
      exitCode: 4,
      messages: [],
      unanswered: [1],
    });
  });

  test('ends in time with a server that never answers, and asks it nothing more', async () => {
    const told = server('');
    const startedAt = performance.now();
    expect(await talkTo(told, { messages: [1, 2, 3, 4].map(question) })).toEqual({
      ...IN_ORDER,
      messages: [],
      unanswered: [1],
    });
    expect(performance.now() - startedAt).toBeLessThan(LIMITS.conversationMs);
  });

  test('says that an answer came too late, though it came while the server ended', async () => {
    const told = server('late = message.id;', 'say({ id: late, result: {} });').map((part) => `let late;${part}`);
    expect(await talkTo([process.execPath, '-e', told[2] ?? ''], { messages: [question(1)] })).toEqual({
      ...IN_ORDER,
      messages: [{ id: 1, result: {} }],
      unanswered: [1],
    });
  });

  test('ends in time with a server that is late each time', async () => {
    const told = server('await Bun.sleep(1100); say({ id: message.id, result: {} });');
    expect(await talkTo(told, { messages: [1, 2, 3, 4].map(question) })).toMatchObject({ unanswered: [3] });
  });

  test('ends a server that stays when its client is gone', async () => {
    const told = server('say({ id: message.id, result: {} });', 'await Bun.sleep(60_000);');
    expect(await talkTo(told, { messages: [question(1)] })).toMatchObject({ ending: 'stayed', unanswered: [] });
  });

  test('does not wait for what a server left behind with its output', async () => {
    const told = server(
      `const left = Bun.spawn(['${process.execPath}', '-e', 'await Bun.sleep(5000)'], { stderr: 'inherit', stdout: 'inherit' });
      left.unref();
      say({ id: message.id, result: { left: left.pid } });`,
      'process.exit(0);',
    );
    const startedAt = performance.now();
    const conversation = await talkTo(told, { messages: [question(1)] });
    const tookMs = performance.now() - startedAt;
    const left = valueAt(conversation, ['messages', 0, 'result', 'left']);
    // It was there all the time, and nothing of the test is left behind.
    expect(process.kill(Number(left), 'SIGKILL')).toBe(true);
    expect(conversation).toMatchObject({ ...IN_ORDER });
    expect(tookMs).toBeLessThan(LIMITS.conversationMs);
  });

  test('counts bytes, and those of the whole report', async () => {
    const overrun = {
      ...IN_ORDER,
      ending: 'output-limit',
      exitCode: null,
      isLastLineEnded: false,
      messages: [],
    };
    // Fewer characters than the limit of a stream, and more bytes.
    const wide = server("say({ id: message.id, result: '\\u20ac'.repeat(8000) });");
    expect(await talkTo(wide, { messages: [question(1)] })).toEqual({ ...overrun, unanswered: [1] });
    // Each stream within its limit, and both together with the identifiers that nobody asked for past that of a report.
    const talkative = server(`say({ id: message.id, result: {} });
      for (const id of ['a', 'b', 'c']) { say({ id: id.repeat(5000), result: {} }); }`);
    expect(await talkTo(talkative, { messages: [question(1)] })).toEqual(overrun);
  });

  test.each(['process.stdout', 'process.stderr'])('stops listening to a server that floods %s', async (stream) => {
    const told = server(`while (true) { ${stream}.write('x'.repeat(4096)); await Bun.sleep(0); }`);
    expect(await talkTo(told, { messages: [question(1)] })).toEqual({
      ...IN_ORDER,
      ending: 'output-limit',
      exitCode: null,
      isLastLineEnded: false,
      messages: [],
      unanswered: [1],
    });
  });

  test('says which answers nobody waited for', async () => {
    const told = server(`say({ id: message.id, result: {} });
      if (message.id === 1) { say({ id: 1, result: {} }); say({ id: 9, result: {} }); }`);
    expect(await talkTo(told, { messages: [question(1), question(2)] })).toMatchObject({
      unanswered: [],
      unasked: [1, 9],
    });
    const eager = server('if (message.id === 1) { say({ id: 2, result: {} }); say({ id: 1, result: {} }); }');
    expect(await talkTo(eager, { messages: [question(1), question(2)] })).toMatchObject({
      unanswered: [2],
      unasked: [2],
    });
  });

  test('says when the last line was not ended, and what was left without an answer at the end', async () => {
    const told = server('process.stdout.write(JSON.stringify({ id: message.id, result: {} }));');
    expect(await talkTo(told, { hangsUp: true, messages: [question(1)] })).toEqual({
      ...IN_ORDER,
      isLastLineEnded: false,
      messages: [{ id: 1, result: {} }],
    });
    expect(await talkTo(server(''), { hangsUp: true, messages: [question(1), question(2)] })).toMatchObject({
      unanswered: [1, 2],
    });
  });

  test.each([
    { asked: [question(1)], ending: 'exited', onEnd: '' },
    { asked: [question(1)], ending: 'stayed', onEnd: 'await Bun.sleep(60_000);' },
    { asked: [], ending: 'exited', onEnd: '' },
    { asked: [], ending: 'stayed', onEnd: 'await Bun.sleep(60_000);' },
  ])('gives a slow server its time before the one to end: $asked.length asked, $ending', async (slow) => {
    const [bun = '', option = '', program = ''] = server('say({ id: message.id, result: {} });', slow.onEnd);
    const told = [bun, option, `await Bun.sleep(600); ${program}`];
    expect(await talkTo(told, { hangsUp: true, messages: slow.asked })).toEqual({
      ...IN_ORDER,
      ending: slow.ending,
      exitCode: slow.ending === 'exited' ? 0 : null,
      messages: slow.asked.map(() => ({ id: 1, result: {} })),
    });
  });

  test('says that an answer came too late to a client that hung up, though it came while the server ended', async () => {
    const told = server(`setTimeout(say, ${LIMITS.answerMs + 50}, { id: message.id, result: {} });`);
    expect(await talkTo(told, { hangsUp: true, messages: [question(1)] })).toMatchObject({ unanswered: [1] });
  });

  test('does not wait for an answer of what a server left behind', async () => {
    const answer = 'await Bun.sleep(1200); console.log(JSON.stringify({ id: 1, result: {} }));';
    const told = server(
      `Bun.spawn(['${process.execPath}', '-e', '${answer}'], { stdout: 'inherit' }); process.exit(0);`,
    );
    expect(await talkTo(told, { hangsUp: true, messages: [question(1)] })).toEqual({
      ...IN_ORDER,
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
