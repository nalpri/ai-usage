/**
 * Waits until a serving engine has told the end of each command it took, and prints every end that it told: `bun
 * command-ends.ts` with a plan as JSON on standard input. The status of an engine counts its sources and its
 * publications, and not the command it is at, so nothing else says that what a command does is over. An engine tells
 * the latest ends again to whoever opens its events, so that this may start after them. An end that does not come is
 * not among those printed: that is for whoever asked to tell.
 */
import { readFileSync } from 'node:fs';
import { eventReader } from './event-stream';

interface Plan {
  readonly commandIds: readonly string[];
  readonly events: { readonly headers: Readonly<Record<string, string>>; readonly path: string };
  readonly port: number;
  readonly rendezvous: string;
  readonly timeoutMs: number;
}

interface EngineEvent {
  readonly completion?: { readonly commandId?: unknown };
  readonly event?: unknown;
}

/** How long it listens on once every command has ended: one that ends twice tells so at once. */
const LISTENS_ON_MS = 100;

const { commandIds, events, port, rendezvous, timeoutMs } = JSON.parse(await Bun.stdin.text()) as Plan;
const { token } = JSON.parse(readFileSync(rendezvous, 'utf8')) as { readonly token: string };
const headers = Object.fromEntries(
  Object.entries(events.headers).map(([name, value]) => [name, value.replace('{token}', token)]),
);
const pending = new Set<unknown>(commandIds);
const ends: unknown[] = [];
const over = new AbortController();
const signal = AbortSignal.any([over.signal, AbortSignal.timeout(timeoutMs)]);

const note = (data: string): void => {
  const { completion, event } = JSON.parse(data) as EngineEvent;
  if (event !== 'command-completed') {
    return;
  }
  ends.push(completion ?? null);
  if (pending.delete(completion?.commandId) && pending.size === 0) {
    setTimeout(() => over.abort(), LISTENS_ON_MS);
  }
};

/** The events until it is over, or until the engine tells no more of them: it may refuse them, or end. */
async function* received(): AsyncGenerator<Uint8Array> {
  try {
    const { body, ok } = await fetch(`http://127.0.0.1:${port}${events.path}`, { headers, signal });
    if (ok && body !== null) {
      yield* body as unknown as AsyncIterable<Uint8Array>;
    }
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  }
}

const decoder = new TextDecoder();
const read = eventReader();
for await (const chunk of received()) {
  for (const data of read(decoder.decode(chunk, { stream: true }))) {
    note(data);
  }
}
process.stdout.write(JSON.stringify(ends));
process.exit(0);
