/**
 * Waits until a serving engine has told the end of each command it took: `bun command-ends.ts` with a plan as JSON on
 * standard input. The status of an engine counts its sources and its publications, and not the command it is at, so
 * nothing else says that what a command does is over. An engine tells the latest ends again to whoever opens its
 * events, so that this may start after them.
 */
import { readFileSync } from 'node:fs';
import { NEVER_FINISHED } from './client-exit';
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

const { commandIds, events, port, rendezvous, timeoutMs } = JSON.parse(await Bun.stdin.text()) as Plan;
const { token } = JSON.parse(readFileSync(rendezvous, 'utf8')) as { readonly token: string };
const headers = Object.fromEntries(
  Object.entries(events.headers).map(([name, value]) => [name, value.replace('{token}', token)]),
);
const pending = new Set<unknown>(commandIds);
let problem = 'The engine closed its events';
try {
  const signal = AbortSignal.timeout(timeoutMs);
  const { body, ok, status } = await fetch(`http://127.0.0.1:${port}${events.path}`, { headers, signal });
  if (!ok) {
    throw new Error(`The engine answered ${status}`);
  }
  const decoder = new TextDecoder();
  const read = eventReader();
  for await (const chunk of body ?? []) {
    for (const data of read(decoder.decode(chunk as Uint8Array, { stream: true }))) {
      const { completion, event } = JSON.parse(data) as EngineEvent;
      if (event === 'command-completed') {
        pending.delete(completion?.commandId);
      }
    }
    if (pending.size === 0) {
      process.exit(0);
    }
  }
} catch (error) {
  problem = error instanceof Error ? error.message : String(error);
}
process.stderr.write(`${problem}, before it told the end of ${[...pending].join(', ')}.\n`);
process.exit(NEVER_FINISHED);
