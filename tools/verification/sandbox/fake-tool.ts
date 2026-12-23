/**
 * The program behind every fake executable. It runs inside the sandbox, records its bounded arguments in a file
 * the product does not know about, then behaves as its `<name>.behaviour.json` says.
 */
import { appendFileSync, readFileSync } from 'node:fs';
import path from 'node:path';

const CALL_LOG = '/effects/calls.ndjson';
const MAX_ARGUMENTS = 16;
const MAX_ARGUMENT_LENGTH = 256;
const MEBIBYTE = 1024 * 1024;
const FLOOD_CHUNK = 'x'.repeat(64 * 1024);

const executable = process.argv[1] ?? '';
const tool = path.basename(executable);
const recordedArguments = process.argv
  .slice(2, 2 + MAX_ARGUMENTS)
  .map((argument) => argument.slice(0, MAX_ARGUMENT_LENGTH));

const record = (method: string | null): void =>
  appendFileSync(CALL_LOG, `${JSON.stringify({ arguments: recordedArguments, method, tool })}\n`);

const holdForever = (): void => {
  setInterval(() => undefined, 60_000);
};

const answer = (line: string, results: Record<string, unknown>): void => {
  const message = JSON.parse(line) as { id?: number | string; method?: string };
  if (message.method === undefined) {
    return;
  }
  record(message.method);
  if (message.id === undefined) {
    return;
  }
  const reply = Object.hasOwn(results, message.method)
    ? { result: results[message.method] }
    : { error: { code: -32_601, message: 'method not found' } };
  process.stdout.write(`${JSON.stringify({ id: message.id, ...reply })}\n`);
};

const serveJsonRpc = async (results: Record<string, unknown>): Promise<void> => {
  for await (const line of console) {
    if (line.trim() !== '') {
      answer(line, results);
    }
  }
};

const detach = (port: number): void => {
  const child = Bun.spawn(
    [
      process.execPath,
      '-e',
      `Bun.serve({ hostname: '127.0.0.1', port: ${port}, fetch: () => new Response('detached') }); setInterval(() => {}, 60000);`,
    ],
    { detached: true, stderr: 'ignore', stdin: 'ignore', stdout: 'ignore' },
  );
  child.unref();
};

const behaviour = JSON.parse(readFileSync(`${executable}.behaviour.json`, 'utf8'));
record(null);
switch (behaviour.kind) {
  case 'allocate': {
    const held = new Uint8Array(behaviour.megabytes * MEBIBYTE).fill(1);
    await Bun.sleep(behaviour.holdMs);
    process.exitCode = held[0] === 1 ? 0 : 1;
    break;
  }
  case 'detach':
    detach(behaviour.port);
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
  case 'json-rpc':
    await serveJsonRpc(behaviour.results);
    break;
  default:
    throw new Error(`Unknown fake behaviour ${JSON.stringify(behaviour.kind)}.`);
}
