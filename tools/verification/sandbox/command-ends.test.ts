import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

const FIRST = { command: 'set-machine-label', commandId: 'first', state: 'succeeded' };
const SECOND = { command: 'publish', commandId: 'second', state: 'failed' };

describe('the ends of commands that an engine tells', () => {
  let directory: string;
  beforeEach(async () => {
    directory = await mkdtemp(path.join(tmpdir(), 'command-ends-'));
    await writeFile(path.join(directory, 'rendezvous.json'), JSON.stringify({ token: 'synthetic' }));
  });
  afterEach(() => rm(directory, { force: true, recursive: true }));

  /** What is printed beside an engine that tells these events, and then nothing more, whether it hangs up or not. */
  const toldBy = async (events: readonly object[], { hangsUp = false, status = 200, timeoutMs = 5000 } = {}) => {
    const { promise: isOver, resolve: end } = Promise.withResolvers<void>();
    using engine = Bun.serve({
      fetch: ({ headers }) =>
        new Response(
          new ReadableStream({
            start: async (stream) => {
              stream.enqueue(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(''));
              if (!hangsUp) {
                await isOver;
              }
              stream.close();
            },
          }),
          { status: headers.get('authorization') === 'Bearer synthetic' ? status : 401 },
        ),
      hostname: '127.0.0.1',
      port: 0,
    });
    const plan = {
      commandIds: ['first', 'second'],
      events: { headers: { authorization: 'Bearer {token}' }, path: '/v1/events' },
      port: engine.port,
      rendezvous: path.join(directory, 'rendezvous.json'),
      timeoutMs,
    };
    const reader = Bun.spawn([process.execPath, '--no-env-file', path.join(import.meta.dir, 'command-ends.ts')], {
      stderr: 'ignore',
      stdin: new Blob([JSON.stringify(plan)]),
      stdout: 'pipe',
    });
    const [printed, exitCode] = await Promise.all([new Response(reader.stdout).text(), reader.exited]);
    end();
    return { ends: JSON.parse(printed) as unknown, exitCode };
  };
  const completed = (completion: object) => ({ completion, event: 'command-completed' });

  test('are all printed, one that is told twice and that of another command included', async () => {
    const other = { command: 'publish', commandId: 'other', state: 'succeeded' };
    const events = [{ event: 'status' }, ...[other, FIRST, FIRST, SECOND, SECOND].map(completed)];
    expect(await toldBy(events)).toEqual({ ends: [other, FIRST, FIRST, SECOND, SECOND], exitCode: 0 });
  });

  test('are printed without one that does not come', async () => {
    const ends = { ends: [FIRST], exitCode: 0 };
    expect(await toldBy([completed(FIRST)], { hangsUp: true })).toEqual(ends);
    expect(await toldBy([completed(FIRST)], { timeoutMs: 300 })).toEqual(ends);
    expect(await toldBy([completed(FIRST), completed(SECOND)], { status: 503 })).toEqual({ ends: [], exitCode: 0 });
  });
});
