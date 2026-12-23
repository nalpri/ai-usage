/**
 * The client of one loopback server inside the sandbox: `bun http-client.ts` with a plan as JSON on standard input.
 * It waits until the port listens, sends the requests one by one and prints each response as received. A server with
 * work of its own is given the time to finish it, before the first request and after the last: what it does by itself
 * is then the same in every run, and what a request caused is complete.
 */
import { readFileSync } from 'node:fs';
import { connect } from 'node:net';
import { NEVER_FINISHED } from './client-exit';

const MAX_BODY_BYTES = 8 * 1024 * 1024;
/** Replaced by the token the server published, which stays inside the sandbox. */
const TOKEN = '{token}';

interface Plan {
  /** Where the server reports its own work, and the values that say it has none left. */
  readonly idle?: {
    readonly headers: Readonly<Record<string, string>>;
    readonly path: string;
    readonly when: Readonly<Record<string, unknown>>;
  };
  /** How long to wait before a server at work is asked again. */
  readonly idleEveryMs?: number;
  readonly port: number;
  /** For each wait: until the server listens, until it has answered everything, and until it has nothing left to do. */
  readonly readyTimeoutMs: number;
  /** The file a server publishes its token in, if it does. */
  readonly rendezvous?: string;
  readonly requests: readonly {
    readonly body?: string;
    readonly headers?: Readonly<Record<string, string>>;
    readonly method: string;
    readonly path: string;
  }[];
}

const {
  idle,
  idleEveryMs = 5,
  port,
  readyTimeoutMs,
  rendezvous,
  requests,
} = JSON.parse(await Bun.stdin.text()) as Plan;

const isListening = (): Promise<boolean> =>
  new Promise((resolve) => {
    const socket = connect({ host: '127.0.0.1', port });
    socket.on('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.on('error', () => resolve(false));
  });

const readToken = (): string | undefined => {
  if (rendezvous === undefined) {
    return '';
  }
  try {
    return String(JSON.parse(readFileSync(rendezvous, 'utf8')).token);
  } catch {
    // Not published yet.
  }
};

const until = async (condition: () => Promise<boolean>, failure: string, everyMs = 5): Promise<void> => {
  const deadline = performance.now() + readyTimeoutMs;
  while (!(await condition())) {
    if (performance.now() > deadline) {
      throw new Error(failure);
    }
    await Bun.sleep(everyMs);
  }
};

let token = '';
const withToken = (headers: Readonly<Record<string, string>>): Record<string, string> =>
  Object.fromEntries(Object.entries(headers).map(([name, value]) => [name, value.replace(TOKEN, token)]));

/** The value at a dotted path. */
const at = (value: unknown, dotted: string): unknown =>
  dotted.split('.').reduce<unknown>((part, key) => (part as Record<string, unknown> | null)?.[key], value);

const isIdle = async (): Promise<boolean> => {
  if (idle === undefined) {
    return true;
  }
  try {
    const response = await fetch(`http://127.0.0.1:${port}${idle.path}`, { headers: withToken(idle.headers) });
    const status: unknown = await response.json();
    return Object.entries(idle.when).every(([dotted, expected]) => at(status, dotted) === expected);
  } catch {
    // It does not say, so it is asked again until the time is up.
    return false;
  }
};

await until(async () => {
  const published = (await isListening()) ? readToken() : undefined;
  token = published ?? '';
  return published !== undefined;
}, 'The server does not listen.');
const untilIdle = async (failure: string): Promise<void> => {
  try {
    await until(isIdle, failure, idleEveryMs);
  } catch (error) {
    process.stderr.write(`${String(error)}\n`);
    process.exit(NEVER_FINISHED);
  }
};
await untilIdle('The server never finished its own work.');
const answersBy = performance.now() + readyTimeoutMs;
const responses: unknown[] = [];
const send = async ({ body, headers = {}, method, path }: Plan['requests'][number]) => {
  const response = await fetch(`http://127.0.0.1:${port}${path}`, {
    ...(body === undefined ? {} : { body }),
    headers: withToken(headers),
    method,
    redirect: 'manual',
    signal: AbortSignal.timeout(Math.max(1, Math.round(answersBy - performance.now()))),
  });
  const text = await response.text();
  // The only header whose repetitions cannot be told as one text.
  const cookies = response.headers.getSetCookie();
  return {
    body: text.slice(0, MAX_BODY_BYTES),
    headers: { ...Object.fromEntries(response.headers), ...(cookies.length === 0 ? {} : { 'set-cookie': cookies }) },
    status: response.status,
  };
};
for (const request of requests) {
  try {
    responses.push(await send(request));
  } catch (error) {
    // A server that listens, then closes on a request or never answers it, has treated it that way.
    const { code, name } = error as { readonly code?: string; readonly name?: string };
    responses.push({ failure: typeof code === 'string' ? code : (name ?? 'no response') });
  }
}
await untilIdle('The server never finished the work it was given.');
process.stdout.write(`${JSON.stringify(responses)}\n`);
