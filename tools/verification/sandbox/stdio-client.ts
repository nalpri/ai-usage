/**
 * The client of a server that talks over its standard input and output, one JSON message a line:
 * `bun stdio-client.ts` with a plan as JSON on standard input. It starts the server, says one message after the other
 * and prints every line it was told. A message with an identifier is a question, and the next one waits for its answer.
 * It ends its side of the conversation last, and tells how the server took it.
 */
import { setTimeout as after } from 'node:timers/promises';

interface Plan {
  readonly command: readonly string[];
  /** Added to the environment the client itself was given. */
  readonly env: Readonly<Record<string, string>>;
  /** Says everything at once and ends its side without waiting for an answer. */
  readonly hangsUp: boolean;
  /** Each as the line it is sent as. */
  readonly lines: readonly string[];
  /** For each wait: until a question is answered, and until the server ended after the client did. */
  readonly timeoutMs: number;
}

const { command, env, hangsUp, lines, timeoutMs } = JSON.parse(await Bun.stdin.text()) as Plan;

const parsed = (line: string): { readonly id?: unknown; readonly method?: unknown } => {
  try {
    const message: unknown = JSON.parse(line);
    return typeof message === 'object' && message !== null ? message : {};
  } catch {
    // Said on purpose, or told by a server that writes something else there: a line all the same.
    return {};
  }
};

const server = Bun.spawn([...command], {
  env: { ...process.env, ...env },
  stderr: 'pipe',
  stdin: 'pipe',
  stdout: 'pipe',
});
/** Whether it came first. What waits for the time does not keep the client. */
const inTime = (event: Promise<unknown>, limitMs: number): Promise<boolean> =>
  Promise.race([event.then(() => true), after(limitMs, false, { ref: false })]);

const told: string[] = [];
let hasEnded = false;
let noteLine = (): void => undefined;
const reading = (async () => {
  const decoder = new TextDecoder();
  let rest = '';
  for await (const chunk of server.stdout) {
    rest += decoder.decode(chunk, { stream: true });
    const complete = rest.split('\n');
    rest = complete.pop() ?? '';
    told.push(...complete);
    noteLine();
  }
  if (rest !== '') {
    told.push(rest);
  }
  hasEnded = true;
  noteLine();
})();
const errors = new Response(server.stderr).text();

/** Whether it came in time. A server that ended says nothing more. */
const until = async (holds: () => boolean): Promise<boolean> => {
  const deadline = performance.now() + timeoutMs;
  while (!holds()) {
    const next = new Promise<void>((resolve) => {
      noteLine = resolve;
    });
    if (hasEnded || !(await inTime(next, Math.max(0, deadline - performance.now())))) {
      return holds();
    }
  }
  return true;
};

const unanswered: unknown[] = [];
for (const line of lines) {
  try {
    server.stdin.write(`${line}\n`);
    await server.stdin.flush();
  } catch {
    // It ended before it was told everything, which its ending shows.
    break;
  }
  const { id, method } = parsed(line);
  if (hangsUp || id === undefined || method === undefined) {
    continue;
  }
  if (!(await until(() => told.some((answer) => parsed(answer).id === id && parsed(answer).method === undefined)))) {
    unanswered.push(id);
  }
}
await Promise.resolve(server.stdin.end()).catch(() => undefined);
const endedByItself = await inTime(server.exited, timeoutMs);
if (!endedByItself) {
  server.kill('SIGKILL');
}
const exitCode = await server.exited;
await reading;
process.stdout.write(`${JSON.stringify({ endedByItself, exitCode, stderr: await errors, told, unanswered })}\n`);
