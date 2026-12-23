/**
 * The program behind every fake executable. It runs inside the sandbox, reports its bounded arguments to the runner
 * and waits until they are recorded, then behaves as its `<name>.behaviour.json` says.
 */
import { readFileSync } from 'node:fs';
import { connect } from 'node:net';
import path from 'node:path';
import { CALL_SOCKET_NAME } from './fake-tool-protocol';

const CALL_SOCKET = `/effects/${CALL_SOCKET_NAME}`;
const MAX_ARGUMENTS = 16;
const MAX_ARGUMENT_LENGTH = 256;
const MAX_PARAMETERS_LENGTH = 8 * 1024;
const MEBIBYTE = 1024 * 1024;
const FLOOD_CHUNK = 'x'.repeat(64 * 1024);

const executable = process.argv[1] ?? '';
const tool = path.basename(executable);
const recordedArguments = process.argv
  .slice(2, 2 + MAX_ARGUMENTS)
  .map((argument) => argument.slice(0, MAX_ARGUMENT_LENGTH));

/** Parameters too long to keep are cut, and are then a text instead of a value. */
const bounded = (parameters: unknown): unknown => {
  const text = JSON.stringify(parameters);
  return text.length > MAX_PARAMETERS_LENGTH ? text.slice(0, MAX_PARAMETERS_LENGTH) : parameters;
};

const RECORDED = /^recorded (\d+)$/m;

/** How often the same was asked before, once the runner holds the call. A tool that cannot report one must not act on it. */
const record = (method: string | null, parameters: unknown = null): Promise<number> =>
  new Promise((resolve, reject) => {
    const socket = connect(CALL_SOCKET);
    let reply = '';
    socket.on('data', (chunk) => {
      reply += String(chunk);
    });
    socket.on('error', reject);
    socket.on('close', () => {
      const before = RECORDED.exec(reply)?.[1];
      if (before === undefined) {
        reject(new Error('The call was not recorded.'));
      } else {
        resolve(Number(before));
      }
    });
    const call = { arguments: recordedArguments, method, parameters: bounded(parameters), process: process.pid, tool };
    socket.write(`${JSON.stringify(call)}\n`);
  });

const holdForever = (): void => {
  setInterval(() => undefined, 60_000);
};

type Results = Record<string, unknown>;
type Turns = Record<string, readonly unknown[]>;

const answer = async (line: string, results: Results, turns: Turns): Promise<void> => {
  const message = JSON.parse(line) as { id?: number | string; method?: string; params?: unknown };
  if (message.method === undefined) {
    return;
  }
  const before = await record(message.method, message.params ?? null);
  if (message.id === undefined) {
    return;
  }
  const inTurn = turns[message.method] ?? [];
  const known = inTurn.length > 0 ? { [message.method]: inTurn[before % inTurn.length] } : results;
  const reply = Object.hasOwn(known, message.method)
    ? { result: known[message.method] }
    : { error: { code: -32_601, message: 'method not found' } };
  process.stdout.write(`${JSON.stringify({ id: message.id, ...reply })}\n`);
};

const serveJsonRpc = async (results: Results, turns: Turns): Promise<void> => {
  for await (const line of console) {
    if (line.trim() !== '') {
      await answer(line, results, turns);
    }
  }
};

const isListening = (port: number): Promise<boolean> =>
  new Promise((resolve) => {
    const socket = connect({ host: '127.0.0.1', port });
    socket.on('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.on('error', () => resolve(false));
  });

const detach = async (port: number, megabytes: number): Promise<void> => {
  const program = `let held;
process.on('SIGUSR2', () => { held = new Uint8Array(${megabytes * MEBIBYTE}).fill(1); });
Bun.serve({ hostname: '127.0.0.1', port: ${port}, fetch: () => new Response(String(held?.length)) });`;
  const options = { detached: true, stderr: 'ignore', stdin: 'ignore', stdout: 'ignore' } as const;
  Bun.spawn([process.execPath, '-e', program], options).unref();
  while (!(await isListening(port))) {
    await Bun.sleep(5);
  }
};

/** Leaves a process behind that waits until this one is gone, then takes the memory and holds it for a while. */
const leaveBehind = (megabytes: number, holdMs: number): void => {
  const program = `const parent = process.ppid;
while (process.ppid === parent) { await Bun.sleep(1); }
const held = new Uint8Array(${megabytes * MEBIBYTE}).fill(1);
await Bun.sleep(${holdMs});
process.exitCode = held.at(-1) === 1 ? 0 : 1;`;
  const options = { detached: true, stderr: 'ignore', stdin: 'ignore', stdout: 'ignore' } as const;
  Bun.spawn([process.execPath, '-e', program], options).unref();
};

const multiply = async (command: string[]): Promise<never> => {
  for (;;) {
    Bun.spawn(command, { detached: true, stderr: 'inherit', stdin: 'ignore', stdout: 'ignore' });
    await Bun.sleep(1);
  }
};

const behaviour = JSON.parse(readFileSync(`${executable}.behaviour.json`, 'utf8'));
await record(null);
switch (behaviour.kind) {
  case 'allocate': {
    const held = new Uint8Array(behaviour.megabytes * MEBIBYTE).fill(1);
    await Bun.sleep(behaviour.holdMs);
    process.exitCode = held[0] === 1 ? 0 : 1;
    break;
  }
  case 'detach':
    await detach(behaviour.port, behaviour.megabytes);
    break;
  case 'exit':
    process.stdout.write(behaviour.stdout);
    process.stderr.write(behaviour.stderr);
    process.exitCode = behaviour.code;
    break;
  case 'flood':
    for (;;) {
      process.stdout.write(FLOOD_CHUNK);
      await Bun.sleep(0);
    }
  case 'hang':
    process.on('SIGTERM', () => undefined);
    holdForever();
    break;
  case 'json-rpc': {
    const isLeftBehind = behaviour.ballastOutlivesMs !== undefined;
    const held = new Uint8Array(isLeftBehind ? 0 : (behaviour.ballastMegabytes ?? 0) * MEBIBYTE).fill(1);
    if (isLeftBehind) {
      leaveBehind(behaviour.ballastMegabytes ?? 0, behaviour.ballastOutlivesMs);
    }
    await serveJsonRpc(behaviour.results, behaviour.turns ?? {});
    // Read once more, so that nothing frees it before the end.
    process.exitCode = held.at(-1) === 0 ? 1 : 0;
    break;
  }
  case 'multiply':
    await multiply(behaviour.command);
    break;
  default:
    throw new Error(`Unknown fake behaviour ${JSON.stringify(behaviour.kind)}.`);
}
