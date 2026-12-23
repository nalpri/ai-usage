/**
 * Follows one serving engine from inside the sandbox, by its own event stream: `bun watch-engine.ts` with the port and
 * the file of its token as JSON on standard input. It asks for nothing else, so that it costs the engine as little as
 * a page that is open. It prints one line per event it receives, dated by the clock that every process of the host
 * shares, and ends when the stream does.
 */
import { readFileSync } from 'node:fs';
import { uptimeMs } from './clock';

const RETRY_MS = 5;
const GIVE_UP_MS = 60_000;

interface Plan {
  readonly headers: Readonly<Record<string, string>>;
  readonly path: string;
  readonly port: number;
  readonly rendezvous: string;
}

const { headers, path, port, rendezvous } = JSON.parse(await Bun.stdin.text()) as Plan;

const print = (line: Readonly<Record<string, unknown>>): void => {
  process.stdout.write(`${JSON.stringify({ atMs: uptimeMs(), ...line })}\n`);
};

const open = async (): Promise<Response | undefined> => {
  try {
    const { token } = JSON.parse(readFileSync(rendezvous, 'utf8')) as { readonly token: string };
    const withToken = Object.entries(headers).map(([name, value]) => [name, value.replace('{token}', token)]);
    const response = await fetch(`http://127.0.0.1:${port}${path}`, { headers: Object.fromEntries(withToken) });
    // The token may still be the one of the engine before.
    return response.status === 401 ? undefined : response;
  } catch {
    // It does not listen yet.
  }
};

const startedAt = performance.now();
let stream = await open();
while (stream === undefined) {
  if (performance.now() - startedAt > GIVE_UP_MS) {
    throw new Error('The engine never opened its event stream.');
  }
  await Bun.sleep(RETRY_MS);
  stream = await open();
}
if (!stream.ok) {
  throw new Error(`The engine answered ${stream.status}.`);
}
print({ kind: 'open' });
const decoder = new TextDecoder();
let pending = '';
try {
  for await (const chunk of stream.body ?? []) {
    pending += decoder.decode(chunk as Uint8Array, { stream: true });
    const frames = pending.split('\n\n');
    pending = frames.pop() ?? '';
    for (const frame of frames) {
      const data = frame.split('\n').find((line) => line.startsWith('data: '));
      if (data !== undefined) {
        print({ event: JSON.parse(data.slice('data: '.length)), kind: 'event' });
      }
    }
  }
} catch {
  // The engine was ended in the middle of a line.
}
print({ kind: 'closed' });
