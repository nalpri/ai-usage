/**
 * The program behind a fake executable that is asked by its command line, such as `git` or the one that runs a review.
 * It reports how it was started, answers what its `<name>.behaviour.json` says, and may go on until it is stopped.
 *
 * It has a program of its own beside `fake-tool.ts`, which is part of what the measurements of the reference rest on.
 */
import { readFileSync } from 'node:fs';
import { connect } from 'node:net';
import path from 'node:path';
import { CALL_SOCKET_NAME } from './fake-tool-protocol';
import type { ScriptedAnswer } from './fake-tools';

const CALL_SOCKET = `/effects/${CALL_SOCKET_NAME}`;
const MAX_ARGUMENTS = 64;
const MAX_ARGUMENT_LENGTH = 512;
const MAX_TEXT_LENGTH = 8 * 1024;
const RECORDED = /^recorded \d+$/m;
const ARGUMENT_AFTER = /<argument after ([^<>]+)>/g;

const executable = process.argv[1] ?? '';
const given = process.argv.slice(2);

/** Reports one call and waits until the runner holds it. A tool that cannot report must not act. */
const record = (method: string | null, parameters: unknown = null): Promise<void> =>
  new Promise((resolve, reject) => {
    const socket = connect(CALL_SOCKET);
    let reply = '';
    socket.on('data', (chunk) => {
      reply += String(chunk);
    });
    socket.on('error', reject);
    socket.on('close', () => (RECORDED.test(reply) ? resolve() : reject(new Error('The call was not recorded.'))));
    const call = {
      arguments: given.slice(0, MAX_ARGUMENTS).map((argument) => argument.slice(0, MAX_ARGUMENT_LENGTH)),
      method,
      parameters,
      process: process.pid,
      tool: path.basename(executable),
    };
    socket.write(`${JSON.stringify(call)}\n`);
  });

/** Whether the arguments hold these words side by side. */
const isAskedFor = (words: readonly string[]): boolean =>
  given.some((_, start) => words.every((word, index) => given[start + index] === word)) || words.length === 0;

const said = (text: string): string =>
  text
    .replaceAll(ARGUMENT_AFTER, (_, name: string) => given[given.indexOf(name) + 1] ?? '')
    .replaceAll('<directory>', () => process.cwd());

const { answers } = JSON.parse(readFileSync(`${executable}.behaviour.json`, 'utf8')) as {
  readonly answers: readonly ScriptedAnswer[];
};
const answer = answers.find(({ asked }) => isAskedFor(asked));
await record(null);
if (answer === undefined) {
  process.stderr.write(`Nothing is scripted for ${given.join(' ')}\n`);
  process.exit(64);
}

const { afterMs = 0, code = 0, reads, results, stays, stderr = '', stdout = '', variables = [] } = answer;
const told = Object.fromEntries(variables.map((name) => [name, process.env[name] ?? null]));
await record('started', { directory: process.cwd(), ...told });
if (results !== undefined) {
  for await (const line of console) {
    const message = JSON.parse(line === '' ? '{}' : line) as {
      id?: number | string;
      method?: string;
      params?: unknown;
    };
    if (message.method === undefined) {
      continue;
    }
    await record(message.method, message.params ?? null);
    if (message.id !== undefined) {
      const reply = Object.hasOwn(results, message.method)
        ? { result: results[message.method] }
        : { error: { code: -32_601, message: 'method not found' } };
      process.stdout.write(`${JSON.stringify({ id: message.id, ...reply })}\n`);
    }
  }
}
if (reads === true) {
  await record('read', (await Bun.stdin.text()).slice(0, MAX_TEXT_LENGTH));
}
await Bun.sleep(afterMs);
process.stdout.write(said(stdout));
process.stderr.write(said(stderr));
if (stays === true) {
  process.on('SIGTERM', () => process.exit(143));
  setInterval(() => undefined, 60_000);
} else {
  process.exitCode = code;
}
